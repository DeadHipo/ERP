import { NotFoundError, ValidationError } from '../shared/errors';
import { BLOCKING_KINDS } from '@erp/shared/operation-kinds';
import { SPLIT_DOCUMENT_KINDS } from '@erp/shared/document-kinds';
import { type OwnersService } from '../modules/owners';
import { type SplitsService } from '../modules/splits';
import { type LabelsService } from '../modules/labels';
import type { SourcesService } from '../modules/sources';
import { type CutView, type OperationView, type SettlementsService } from '../modules/settlements';
import type { PublishingSource } from './publishing-source';
import { type AuditService } from '../modules/audit';
import { type AdsService } from '../modules/ads';
import { artistReach, ownerReach } from './owner-scope';
import { scoped, type UnitScope } from './scope';
import { calculate, type Modules, type PeriodFilter } from './calculation';
import { artistBalance, ownerBalance, type BalanceView } from './balance';
import { labelBook, labelVisibility, type LabelBook } from './label-scope';
import { payoutGate } from './payout-gate';
import { cutBoundsOf, cutCalculation, cutCalculationBy, cutFilter, cutOperations, cutOperationsBy } from './as-of';
import { admissionOf, contractThresholds, type AdmissionRows } from './admission';
import type { Admission } from './payout-gate';
import { viewerScope, type Viewer } from './viewer';
import { Decimal, floorToCents } from '../shared/money';

/** The area of a payout or of its gate (D-173 К10): `all` = the whole book. */
export type PayoutArea = 'master' | 'publishing' | 'all';
import { stubPaymentService, type PaymentService } from './payment-service';
import type { Db } from '../shared/pg-db';
import type { ModuleOptions } from './modules';
import { timed, timedSync } from '../shared/timing';

export interface FacadeConfig {
  /**
   * The PostgreSQL database of the modules owners, splits, settlements and publishing (one schema each, D-121).
   * The caller owns the pool and closes it.
   */
  db: Db;
  /** The organization the modules are opened under (D-170); `sources.orgId` must be the same. */
  orgId: string;
  /** Directory of the kept original files (orgs/<orgId>/files/publishing/...). */
  dataDir: string;
  /** The sources module of the same organization: Believe files in PostgreSQL + ClickHouse. The caller owns the connections and closes them. */
  sources: SourcesService;
  /** Payout threshold: not part of the calculation, below it the payout button is unavailable. */
  payoutThresholdCents: number;
  /**
   * D-428, scripts only (`ERP_BOOK` through `connectOrg`): the book a write takes when it names a label of several
   * books and no book: `main` or the name of a book of that label. The API never sets it: there the record must name
   * its book (`400 book_required`).
   */
  defaultBook?: string | undefined;
  paymentService?: PaymentService;
  /**
   * What `openModules` takes besides the publishing directory (D-303, D-323): the zero-erp file instead of the
   * environment (`''` = none) and the buyout items of a dry run. Absent = the environment and the module, as always.
   */
  modules?: Omit<ModuleOptions, 'publishingDir'>;
}

export interface ShareSpec {
  artistId?: string;
  /** An artist not yet in module 1: created without owner ("waiting for documents"). */
  newArtistPseudonym?: string;
  percent: string;
  /** The row's own document (overrides the split's document for this row, D-126). */
  documentId?: string | null;
  /** D-216: an MC row (does not bear the pool carves of other MCs). */
  isMc?: boolean;
}

/** One entry of `owners.artistIndex()`: every artist id (merged ones too) → the surviving artist and its owner. */
export type ArtistIndexEntry = Awaited<ReturnType<OwnersService['artistIndex']>> extends Map<string, infer E> ? E : never;

/**
 * The pseudonym index of ONE write transaction (D-172, the split import): `owners.artistIndex()` read once at the start
 * of the transaction and kept current by the writer itself (every artist it creates, every owner it assigns), so that
 * `createSplit` / `changeSplit` / `resolveShares` called with it (`opts.index`) do not read the whole index per call.
 * Only valid inside the transaction that built it; the API and every other caller pass nothing.
 */
export interface ArtistIndexCache {
  readonly map: Map<string, ArtistIndexEntry>;
}

/** Builds the cache (one `owners.artistIndex()` read); call inside the write transaction that uses it. */
export async function artistIndexCache(owners: Pick<OwnersService, 'artistIndex'>): Promise<ArtistIndexCache> {
  return { map: await owners.artistIndex() };
}

/** Records an artist created (or re-owned) inside the transaction of the cache. */
export function cacheArtist(
  cache: ArtistIndexCache,
  a: { id: string; pseudonym: string; ownerId: string | null },
): void {
  const prev = cache.map.get(a.id);
  cache.map.set(a.id, {
    id: a.id,
    pseudonym: a.pseudonym,
    ownerId: a.ownerId,
    status: a.ownerId ? (prev?.status === 'confirmed' ? 'confirmed' : 'unconfirmed') : 'no_owner',
  });
}

/** The optional last argument of `createSplit` / `changeSplit` / `resolveShares` (D-172). */
export interface SplitWriteOpts {
  index?: ArtistIndexCache;
}

/**
 * Document kinds that can confirm a split row or a participation (`SPLIT_DOCUMENT_KINDS` of `@erp/shared`): an
 * appendix, the contract itself, a buyout document, an assumption (a council decision, never approved), a label
 * decision (D-172) or another document.
 */
const splitDocumentKinds: readonly string[] = SPLIT_DOCUMENT_KINDS;

/** What every facade section works with: the modules and the checks shared between sections. */
export function createFacadeContext(
  config: FacadeConfig,
  m: {
    db: Db;
    owners: OwnersService;
    /** The splits as signed (the buyout is the master layer `layers/buyout.ts`, section C of the buyouts SPEC). */
    splits: SplitsService;
    /** The registry of master buyouts (D-321): the money reads its live items (`Modules.buyouts` of `calculate()`). */
    buyouts: Modules['buyouts'];
    labels: LabelsService;
    sources: SourcesService;
    settlements: SettlementsService;
    publishing: PublishingSource;
    audit: AuditService;
    ads: AdsService;
    /** The no-recoup rules of advertising (D-340): `Modules.adTerms` of `calculate()`. */
    adTerms: Modules['adTerms'];
  },
) {
  const { db, owners, splits, buyouts, labels, sources, settlements, publishing, audit, ads, adTerms } = m;
  const payments = config.paymentService ?? stubPaymentService;
  const modules: Modules = { db, owners, splits, labels, sources, publishing, ads, buyouts, adTerms };

  /**
   * Payouts of an owner that block new money going out: no payment proof, a deferred one, or a proof that is not
   * approved (counted only once approved). Migrated payouts never block.
   */
  async function blockingPayoutsOf(ownerId: string, bookId?: string | null) {
    // the blocking kinds (D-173 FIX-5): payouts and advances, never a buyout; the same rule as the module's and the balance's
    // D-425: an unproved payout closes the payouts of its own book only (`bookId`); without one, of every book
    const pending = (await settlements.listOperations({ ownerId })).filter(
      (o) => (BLOCKING_KINDS as readonly string[]).includes(o.kind) && o.active && !o.migration && (!bookId || o.bookId === bookId),
    );
    const statuses = await owners.documentStatuses(
      pending.map((o) => o.paymentProofId).filter((x): x is string => !!x),
    );
    return pending.filter(
      (o) => !o.paymentProofId || o.deferred || statuses.get(o.paymentProofId) !== 'approved',
    );
  }

  async function opDocIds() {
    return (await settlements.allOperations()).flatMap((o) =>
      [o.documentId, o.paymentProofId].filter((x): x is string => !!x),
    );
  }

  /** The calculation narrowed to a unit scope (D-161); shared by the money aggregates and `masterRows` (D-247). */
  async function calcScoped(scope: UnitScope) {
    return calculate(scoped(modules, scope), await opDocIds());
  }

  async function checkSplitDocument(documentId: string | null | undefined) {
    if (!documentId) return;
    const d = await owners.getDocument(documentId);
    if (!splitDocumentKinds.includes(d.kind))
      throw new ValidationError(
        `A split or participation is confirmed by an appendix, contract, buyout, assumption, label decision or other document, not "${d.kind}"`,
      );
  }

  /** Validates every share before new artists are created, so a rejected split leaves nothing behind in module 1. */
  async function resolveShares(shares: ShareSpec[], opts: SplitWriteOpts = {}) {
    // A merged artist id stands for the surviving artist (D-095): one person can appear only once in a split.
    // With `opts.index` (one import transaction, D-172) the index is not read again, and an artist id is checked in it.
    const cache = opts.index;
    const idx = cache ? cache.map : await owners.artistIndex();
    const canon = (id: string) => idx.get(id)?.id ?? id;
    const ids = shares
      .map((s) => s.artistId)
      .filter((x): x is string => !!x)
      .map(canon);
    if (new Set(ids).size !== ids.length)
      throw new ValidationError('The same artist appears twice in one split');
    const pseudonyms = shares
      .map((s) => s.newArtistPseudonym?.trim().toLowerCase())
      .filter((p): p is string => !!p);
    if (new Set(pseudonyms).size !== pseudonyms.length)
      throw new ValidationError('The same new artist appears twice in one split');
    for (const s of shares) {
      await checkSplitDocument(s.documentId);
      if (s.artistId) {
        if (!cache) await owners.getArtist(s.artistId);
        else if (!idx.has(s.artistId)) throw new NotFoundError('Artist', s.artistId);
      } else if (!s.newArtistPseudonym)
        throw new ValidationError('Each share needs an artistId or a newArtistPseudonym');
    }
    return async () => {
      const out: { artistId: string; percent: string; documentId: string | null; isMc: boolean }[] = [];
      for (const s of shares) {
        if (s.artistId) {
          out.push({ artistId: canon(s.artistId), percent: s.percent, documentId: s.documentId ?? null, isMc: s.isMc === true });
          continue;
        }
        const created = await owners.createArtist({
          pseudonym: s.newArtistPseudonym as string,
          ownerId: null,
          origin: 'split',
        });
        if (cache) cacheArtist(cache, created);
        out.push({ artistId: created.id, percent: s.percent, documentId: s.documentId ?? null, isMc: s.isMc === true });
      }
      return out;
    };
  }

  /** An own label by id (D-168): 404 for an unknown id (every label is own since D-232). */
  async function assertOwnLabel(labelId: string) {
    return labels.getLabel(labelId);
  }

  /**
   * The book a record goes into (D-425). A named book must be a book of the named label (`400 book_not_of_label`); a
   * label alone means its only book, and with several books the record must name one (`400 book_required`): a record
   * never falls silently into the main book. Nothing named = nothing (a record without a label, the old shape).
   */
  async function bookOfWrite(input: { labelId?: string | null | undefined; bookId?: string | null | undefined }): Promise<{ labelId: string; bookId: string } | null> {
    if (input.bookId) {
      const b = await labels.getBook(input.bookId);
      if (input.labelId && input.labelId !== b.labelId)
        throw new ValidationError('The book belongs to another label', { bookId: b.id, labelId: b.labelId }, 'book_not_of_label');
      return { labelId: b.labelId, bookId: b.id };
    }
    if (!input.labelId) return null;
    const label = await assertOwnLabel(input.labelId);
    if (label.books.length !== 1 && config.defaultBook) {
      const b = config.defaultBook === 'main' ? label.books.find((x) => x.isMain) : label.books.find((x) => x.name === config.defaultBook || x.id === config.defaultBook);
      if (!b) throw new ValidationError(`The label «${label.name}» has no book «${config.defaultBook}»`, { books: label.books.map((x) => ({ id: x.id, name: x.name })) }, 'book_required');
      return { labelId: label.id, bookId: b.id };
    }
    if (label.books.length !== 1)
      throw new ValidationError(`The label «${label.name}» has several books: name the book (bookId)`, { books: label.books.map((b) => ({ id: b.id, name: b.name })) }, 'book_required');
    return { labelId: label.id, bookId: (label.books[0] as { id: string }).id };
  }

  /** The book of an own label and who is visible under it (D-168), or nothing when no label is asked. */
  async function labelContext(labelId: string | undefined): Promise<{ book: LabelBook; visible: Awaited<ReturnType<typeof labelVisibility>> } | undefined> {
    if (labelId === undefined) return undefined;
    const book = await timed('labelBook', () => labelBook(modules, labelId), (b) => `${b.fileIds.length} files`);
    const visible = await timed('labelVisibility', () => labelVisibility({ ...modules, settlements }, book), (v) => `${v.isrcs.size} ISRCs, ${v.artistIds.size} pseudonyms, ${v.ownerIds.size} owners`);
    return { book, visible };
  }

  /** The view of a balance under a label (D-168): the label must be an own label. */
  async function viewOf(labelId: string | undefined, bookId?: string): Promise<BalanceView | undefined> {
    // D-425: a book alone names its label; a book of another label is `400 book_not_of_label`
    if (bookId !== undefined) {
      const b = await labels.getBook(bookId);
      if (labelId !== undefined && labelId !== b.labelId)
        throw new ValidationError('The book belongs to another label', { bookId: b.id, labelId: b.labelId }, 'book_not_of_label');
      return { labelId: b.labelId, bookId: b.id };
    }
    if (labelId === undefined) return undefined;
    await assertOwnLabel(labelId);
    return { labelId };
  }

  /**
   * The owner balance and the Believe files it was calculated from (a payout snapshot records them). The calculation
   * reads only the units of the owner's reach (`ownerReach`, D-163, D-164): the same balance, since the balance reads
   * only the units where the owner has an allocation and the reach is a superset of them (checked for every real
   * owner). The payout snapshot is this calculation; the file list it records comes from the registry and is complete.
   * Under a label (D-168) the same calculation is projected to that label's book: the recoup needs every income of
   * the owner, so the reach is never narrowed by the label.
   */
  async function balanceWithFiles(
    ownerId: string,
    f: PeriodFilter = {},
    view?: BalanceView,
    /**
     * D-173: `asOf` cuts the inputs of the balance at the end of a month (`as-of.ts`; the payout never passes it);
     * `area` decides the gate only (without it: the book).
     */
    opts: { asOf?: string; area?: PayoutArea; cut?: { cut: CutView; cuts: readonly CutView[] }; /** D-291: the gate of one pseudonym (its surviving id): its position instead of the owner's payable. */ artistId?: string } = {},
  ) {
    // D-208: the balance at a cut of the view's label: its bounds and the operations up to it or attributed to it
    const bounds = opts.cut ? cutBoundsOf(opts.cut.cut, opts.cut.cuts) : null;
    const opsAt = (ops: OperationView[]) => (bounds ? cutOperationsBy(ops, bounds) : cutOperations(ops, opts.asOf));
    const id = await timed('owners.resolveOwnerId + getOwner', async () => {
      const id = await owners.resolveOwnerId(ownerId);
      await owners.getOwner(id);
      return id;
    });
    const docIds = await timed(
      'settlements.allOperations (document ids)',
      opDocIds,
      (r) => `${r.length} ids`,
    );
    const reach = await timed('ownerReach', () => ownerReach(modules, id), (r) => `${r.isrcs.length} ISRCs`);
    const full = await timed('calculate', () => calculate(scoped(modules, { isrcs: reach.isrcs }), docIds));
    const calc = bounds ? cutCalculationBy(full, bounds) : cutCalculation(full, opts.asOf);
    // the owner and its operations in the same snapshot (inside a payout: the same write transaction)
    const { owner, operations, rows, active, thresholds } = await timed(
      'pg snapshot: owner + operations + admission',
      () =>
        db.snapshot(async () => ({
          owner: await owners.getOwner(id),
          operations: await settlements.listOperations({ ownerId: id }),
          // the admission of the owner (D-176): its payee, holds and answers, the thresholds of the contracts
          rows: {
            payee: (await settlements.listPayees({ ownerId: id, active: true }))[0] ?? null,
            holds: await settlements.listHolds({ ownerId: id, status: 'active' }),
            answers: await settlements.listAnswers({ ownerId: id, active: true }),
          } satisfies AdmissionRows,
          active: (await settlements.listPayees({})).length > 0,
          thresholds: contractThresholds(await owners.approvedContracts(), view?.labelId),
        })),
      (r) => `${r.operations.length} operations`,
    );
    // `confirmedAny` is the gate's input only, never in the answer (D-169)
    const { confirmedAny, ...balance } = timedSync('ownerBalance (JS)', () =>
      ownerBalance(calc, id, opsAt(operations), cutFilter(f, opts.asOf), {}, view),
    );
    // the payouts the owner had are those of the cut (`asOf`): a payout after it does not count
    const admission = admissionOf(rows, { active, thresholdCents: thresholds.get(id) ?? null, labelId: view?.labelId, bookId: view?.bookId, operations: opsAt(operations), canon: (a) => calc.artistIndex.get(a)?.id ?? a });
    return {
      files: calc.believeFiles,
      balance: {
        owner,
        ...balance,
        payout: gateOf({ ...balance, confirmedAny }, opts.area, admission, opts.artistId),
        admission: { ...rows, active: admission.active, thresholdCents: admission.thresholdCents, hadPayout: admission.hadPayout, heldArtistIds: admission.heldArtistIds ?? [] },
      },
    };
  }

  /**
   * The money of one pseudonym from the units of its reach (`artistReach`, D-165): the artist row is the one
   * `ownerBalance()` builds, since that row reads only the units where the pseudonym has an allocation and recoups its
   * positions from its own master income and the owner's publishing (read whole). A merged id answers for the survivor.
   */
  async function artistBalanceWithReach(artistId: string, f: PeriodFilter = {}, view?: BalanceView) {
    const entry = await timed('owners.artistIndex (resolve)', async () => {
      const e = (await owners.artistIndex()).get(artistId);
      if (!e) await owners.getArtist(artistId); // throws not_found
      return e as NonNullable<typeof e>;
    });
    const docIds = await timed('settlements.allOperations (document ids)', opDocIds, (r) => `${r.length} ids`);
    const reach = await timed('artistReach', () => artistReach(modules, entry.id), (r) => `${r.isrcs.length} ISRCs`);
    const calc = await timed('calculate', () => calculate(scoped(modules, { isrcs: reach.isrcs }), docIds));
    const { artist, owner, operations } = await timed(
      'pg snapshot: artist + owner + operations',
      () =>
        db.snapshot(async () => ({
          artist: await owners.getArtist(entry.id),
          owner: entry.ownerId ? await owners.getOwner(entry.ownerId) : null,
          operations: entry.ownerId ? await settlements.listOperations({ ownerId: entry.ownerId }) : [],
        })),
      (r) => `${r.operations.length} operations`,
    );
    const { ownerGate, ...money } = timedSync('artistBalance (JS)', () => artistBalance(calc, entry.id, operations, f, {}, view));
    // D-291: the payout gate of the pseudonym: the checks of its owner (the contract, the payee, the holds, the answer,
    // the payouts without a proof) on the position of this pseudonym
    const ownerId = entry.ownerId;
    const canon = (a: string) => calc.artistIndex.get(a)?.id ?? a;
    const holdsOfOwner = ownerId ? await settlements.listHolds({ ownerId, status: 'active' }) : [];
    const admission = ownerId
      ? await db.snapshot(async () =>
          admissionOf(
            {
              payee: (await settlements.listPayees({ ownerId, active: true }))[0] ?? null,
              holds: holdsOfOwner,
              answers: await settlements.listAnswers({ ownerId, active: true }),
            },
            {
              canon,
              active: (await settlements.listPayees({})).length > 0,
              thresholdCents: contractThresholds(await owners.approvedContracts(), view?.labelId).get(ownerId) ?? null,
              labelId: view?.labelId,
              bookId: view?.bookId,
              operations,
            },
          ),
        )
      : undefined;
    // D-292: the hold of this pseudonym closes its payout (one without a pseudonym closes every pseudonym of the owner)
    const heldHere = admission?.heldArtistIds?.includes(entry.id) ?? false;
    const payout = payoutGate({
      confirmed: ownerGate.confirmed,
      confirmedAny: ownerGate.confirmedAny,
      blocking: ownerGate.blockingPayouts,
      // D-427: the books are never set against each other: over several books what can be paid is Σ of their
      // positive positions (each is paid by its own button); one book is its own position
      payableCents: floorToCents(
        Object.keys(money.byLabel).length > 1 ? Object.values(money.byLabel).reduce((x, b) => x.add(Decimal.max(b.position, 0)), new Decimal(0)) : money.total.position,
      ),
      thresholdCents: config.payoutThresholdCents,
      ...(admission ? { admission: answersOfArtist(heldHere ? { ...admission, held: true } : admission, entry.id) } : {}),
    });
    // the holds the pseudonym sees: its own and those on every pseudonym of its owner, of the book of the view
    const holds = holdsOfOwner.filter(
      (h) => (h.artistId === null || canon(h.artistId) === entry.id) && (view === undefined || h.labelId === null || h.labelId === view.labelId),
    );
    // D-365: what the gate of the pseudonym read from the owner (the legal side): the admission is on, the threshold of
    // the contract, whether the owner had a payout in the book; the payee and the answers are rows of `GET /settlements/admission`
    const admissionRead = admission ? { active: admission.active, thresholdCents: admission.thresholdCents, hadPayout: admission.hadPayout } : null;
    return { artist, owner, ...money, payout, blockingPayouts: ownerGate.blockingPayouts, holds, admission: admissionRead };
  }

  /** What a viewer reaches (D-171): the ISRC rule and the visibility of its labels, read lazily once per call. */
  function scopeOf(viewer: Viewer) {
    return viewerScope({ ...modules, settlements }, viewer);
  }

  /** D-362: an answer «pay» names a pseudonym; the gate of one pseudonym reads only the answers given to it. */
  function answersOfArtist(adm: Admission, artistId: string): Admission {
    if (!adm.answeredByArtist) return adm;
    return { ...adm, answeredCents: adm.answeredByArtist.filter((a) => a.artistId === artistId).map((a) => a.dueCents) };
  }

  /** D-291: the position of a pseudonym a payout takes: the whole, or min(the area, the whole) for one area; none = 0. */
  function artistPositionIn(row: ReturnType<typeof ownerBalance>['artists'][number] | undefined, area?: PayoutArea): Decimal {
    if (!row) return new Decimal(0);
    // D-427: the books are never set against each other: over several books (a label of several books without a book
    // named, or «Все») what can be paid is Σ of the positive positions of the books, as `payableShown` of the owner;
    // one book is its own position (a negative one pays nothing either way)
    const books = Object.values(row.byLabel);
    if (books.length <= 1) {
      if (area === undefined || area === 'all') return row.position;
      return Decimal.min(books.reduce((s, x) => s.add(x.positionByArea[area]), new Decimal(0)), row.position);
    }
    return books.reduce((s, x) => s.add(Decimal.max(area === undefined || area === 'all' ? x.position : Decimal.min(x.positionByArea[area], x.position), 0)), new Decimal(0));
  }

  /**
   * The payout gate of a balance (N19): the very decision the payout button takes. D-292: a hold names a pseudonym.
   * The gate of one pseudonym (`pseudonym`) is closed by its own hold; the owner's button leaves the held pseudonyms
   * out of what it pays.
   */
  function gateOf(
    b: Pick<ReturnType<typeof ownerBalance>, 'confirmed' | 'confirmedAny' | 'blockingPayouts' | 'total' | 'artists'>,
    /** D-173 К10: the area pays min(payable of the area, payable of the book); without it (or `all`) the book. */
    area?: PayoutArea,
    /** D-176: the admission of the owner (payee, holds, answers, the contract threshold); without it the old checks only. */
    admission?: Admission,
    /** D-291: one pseudonym (its surviving id): the gate of its own payout reads its position instead of the owner's payable. */
    pseudonym?: string,
  ) {
    const held = new Set(admission?.heldArtistIds ?? []);
    const ZERO = new Decimal(0);
    let payable: Decimal;
    let adm = admission;
    if (pseudonym !== undefined) {
      payable = artistPositionIn(b.artists.find((a) => a.artistId === pseudonym), area);
      if (adm && held.has(pseudonym)) adm = { ...adm, held: true };
      if (adm) adm = answersOfArtist(adm, pseudonym);
    } else {
      // D-181: what is paid is Σ of the positive positions (`payableShown`), never the net of the formula; D-292:
      // without the positive positions of the pseudonyms on hold
      const rows = b.artists.filter((a) => held.has(a.artistId));
      const out = (ar?: PayoutArea) =>
        rows.reduce((s, a) => s.add(Decimal.max(ar === undefined || ar === 'all' ? a.position : Object.values(a.byLabel).reduce((x, y) => x.add(y.positionByArea[ar]), ZERO), 0)), ZERO);
      const of = (minus: boolean) => {
        const whole = b.total.payableShown.sub(minus ? out() : ZERO);
        return area === undefined || area === 'all' ? whole : Decimal.min(b.total.byArea[area].payableShown.sub(minus ? out(area) : ZERO), whole);
      };
      payable = of(true);
      // everything payable is on hold: the gate says «hold» for the amount held, not «nothing to pay»
      if (adm && rows.length > 0 && floorToCents(payable) <= 0 && floorToCents(of(false)) > 0) {
        payable = of(false);
        adm = { ...adm, held: true };
      }
    }
    return payoutGate({
      confirmed: b.confirmed,
      confirmedAny: b.confirmedAny,
      blocking: b.blockingPayouts,
      payableCents: floorToCents(payable),
      thresholdCents: config.payoutThresholdCents,
      ...(adm ? { admission: adm } : {}),
    });
  }

  return {
    config,
    db,
    owners,
    splits,
    labels,
    sources,
    settlements,
    publishing,
    audit,
    ads,
    payments,
    modules,
    blockingPayoutsOf,
    opDocIds,
    calcScoped,
    checkSplitDocument,
    resolveShares,
    balanceWithFiles,
    artistBalanceWithReach,
    gateOf,
    assertOwnLabel,
    bookOfWrite,
    labelContext,
    viewOf,
    scopeOf,
  };
}

export type FacadeContext = ReturnType<typeof createFacadeContext>;
