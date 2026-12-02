import { RuleViolationError, ValidationError } from '../shared/errors';
import { assertDate, monthOf, monthStart } from '../shared/dates';
import { assertIsrc } from '../shared/identifiers';
import type { ParticipationInput } from '../modules/splits';
import type { FacadeContext } from './context';
import type { ShareSpec, SplitWriteOpts } from './context';
import { ALL_VIEWER, assertViewerHolds, assertViewerLabel, type Viewer } from './viewer';
import { refuseSyntheticWrite } from './buyouts-overlay';
import type { BuyoutMarks } from './buyouts-api';

/** Entry rule (M52): a rule date is the first day of its month, the whole month goes to the new holder. */
const floorToMonth = (d: string) => monthStart(monthOf(assertDate(d)));

/**
 * The same entry rule for an end date (D-130): `valid_to` (exclusive) is floored to its month start too, so a
 * part-month goes to the new holder and `[from, to)` of the predecessor and the successor never overlap. A period
 * that becomes empty after flooring is refused (`empty_period`).
 */
function floorEnd(validFrom: string, validTo: string | null | undefined): string | null {
  if (validTo === null || validTo === undefined || validTo === '') return null;
  const to = floorToMonth(validTo);
  if (to <= validFrom)
    throw new ValidationError(
      `The period ${validFrom} .. ${to} is empty after flooring the end date to the month start`,
      { validFrom, validTo: to },
      'empty_period',
    );
  return to;
}

export function splitsApi(ctx: FacadeContext, marks: BuyoutMarks) {
  // D-321: `splitsRaw` = the signed shares (every write and the reads a write decides on); `splits` = with the buyout
  // overlay (the read screens). A piece of a version cut by a buyout (`<id>~<YYYY-MM>`) is never written: 409.
  const { db, owners, splits, splitsRaw, labels, checkSplitDocument, resolveShares, scopeOf, assertOwnLabel } = ctx;

  /**
   * The rule of a viewer of some labels for a row write (D-171): every ISRC in the files of its labels or in no book
   * (`label_forbidden` otherwise), every cited document of its labels or of any label. Read before the transaction.
   */
  async function checkRowWrite(viewer: Viewer, isrcs: (string | null | undefined)[], documentIds: (string | null | undefined)[]) {
    if (viewer.kind === 'all') return;
    const scope = scopeOf(viewer);
    for (const isrc of isrcs) await scope.assertIsrc(isrc);
    for (const id of new Set(documentIds.filter((x): x is string => !!x)))
      assertViewerLabel(viewer, (await owners.getDocument(id)).labelId);
  }

  const api = {
    /** New artists of the shares and the split are written in one transaction (D-121). */
    async createSplit(input: {
      isrc: string;
      validFrom: string;
      validTo?: string | null;
      shares: ShareSpec[];
      documentId?: string | null;
      note?: string | null;
      /** Who wrote it (`manual` by default; the split import passes `import`, D-172). Not an API field. */
      origin?: string;
    }, viewer: Viewer = ALL_VIEWER, opts: SplitWriteOpts = {}) {
      await checkRowWrite(viewer, [input.isrc], [input.documentId, ...input.shares.map((x) => x.documentId)]);
      return db.transaction(async () => {
        const validFrom = floorToMonth(input.validFrom);
        const validTo = floorEnd(validFrom, input.validTo);
        await checkSplitDocument(input.documentId);
        const build = await resolveShares(input.shares, opts);
        await splitsRaw.checkCreate({
          isrc: input.isrc,
          validFrom,
          validTo,
          percents: input.shares.map((s) => s.percent),
        });
        return splitsRaw.createSplit({ ...input, validFrom, validTo, shares: await build() });
      });
    },
    async changeSplit(input: {
      isrc: string;
      from: string;
      shares: ShareSpec[];
      documentId: string;
      note?: string | null;
      /** Who wrote it (`manual` by default; the split import passes `import`, D-172). Not an API field. */
      origin?: string;
    }, viewer: Viewer = ALL_VIEWER, opts: SplitWriteOpts = {}) {
      await checkRowWrite(viewer, [input.isrc], [input.documentId, ...input.shares.map((x) => x.documentId)]);
      return db.transaction(async () => {
        if (!input.documentId)
          throw new RuleViolationError('A split change requires a confirming document', 'document_required');
        const from = floorToMonth(input.from);
        await checkSplitDocument(input.documentId);
        const build = await resolveShares(input.shares, opts);
        splitsRaw.checkChange({
          isrc: input.isrc,
          from,
          percents: input.shares.map((s) => s.percent),
        });
        return splitsRaw.changeSplit({ ...input, from, shares: await build() });
      });
    },
    async confirmSplit(splitId: string, documentId: string, viewer: Viewer = ALL_VIEWER) {
      refuseSyntheticWrite(splitId);
      if (viewer.kind !== 'all') await checkRowWrite(viewer, [(await splitsRaw.getSplit(splitId)).isrc], [documentId]);
      await checkSplitDocument(documentId);
      return splitsRaw.confirmSplit(splitId, documentId);
    },
    /**
     * «Accept as an assumption» (D-172): ONE document of kind `assumption` under the own label (no file, never approved:
     * `assumption_not_approvable`) set as the split document of every split of the group (every version of the listed
     * ISRCs, or the listed split ids) that has no split document, a non-empty period and at least one row without its
     * own document (`confirmSplit`: those rows inherit it, `layers/split.ts`), so their money waits in C `assumption`
     * instead of `split_unconfirmed`. The others are reported in `skipped` (`has_document`: the split, or every row,
     * already has a document, approved or not; `empty_period`). Nothing to assume = `422 nothing_to_assume` and no
     * document is created, so a repeated call writes nothing. Removing an assumption is `changeSplit` with a real document.
     */
    async assumeSplits(
      input: { labelId?: string | undefined; isrcs?: string[] | undefined; splitIds?: string[] | undefined; reason: string },
      viewer: Viewer = ALL_VIEWER,
    ) {
      const labelId = input.labelId;
      if (!labelId)
        throw new ValidationError('An assumption is made under a label (labelId)', undefined, 'label_required');
      assertViewerHolds(viewer, labelId);
      const isrcs = input.isrcs ? [...new Set(input.isrcs.map(assertIsrc))] : undefined;
      const splitIds = [...new Set(input.splitIds ?? [])];
      for (const id of splitIds) refuseSyntheticWrite(id);
      if (viewer.kind !== 'all') {
        // the ISRC rule of a viewer of some labels (D-171), read before the transaction
        const groupIsrcs = isrcs ?? (await Promise.all(splitIds.map(async (id) => (await splitsRaw.getSplit(id)).isrc)));
        await checkRowWrite(viewer, groupIsrcs, []);
      }
      return db.transaction(async () => {
        await assertOwnLabel(labelId);
        const group = isrcs
          ? await splitsRaw.listSplits({ isrcs })
          : await Promise.all(splitIds.map((id) => splitsRaw.getSplit(id)));
        const assigned: string[] = [];
        const skipped: { splitId: string; code: 'has_document' | 'empty_period' }[] = [];
        for (const s of group) {
          if (s.documentId) skipped.push({ splitId: s.id, code: 'has_document' });
          else if (s.validTo !== null && s.validTo <= s.validFrom) skipped.push({ splitId: s.id, code: 'empty_period' });
          else if (s.shares.every((x) => x.documentId)) skipped.push({ splitId: s.id, code: 'has_document' });
          else assigned.push(s.id);
        }
        if (assigned.length === 0)
          throw new RuleViolationError('No split of the group is without a document', 'nothing_to_assume', { skipped });
        const doc = await owners.createDocument({
          kind: 'assumption',
          title: `Допущение: ${input.reason.trim()}`.slice(0, 200),
          labelId,
          requiresApproval: true,
        });
        for (const id of assigned) await splitsRaw.confirmSplit(id, doc.id);
        return { documentId: doc.id, assigned, skipped };
      });
    },
    async buyout(input: { isrcs: string[]; sellerArtistId: string; effectiveFrom: string; documentId: string }, viewer: Viewer = ALL_VIEWER) {
      await checkRowWrite(viewer, input.isrcs, [input.documentId]);
      return db.transaction(async () => {
        const doc = await owners.getDocument(input.documentId);
        if (doc.kind !== 'buyout')
          throw new ValidationError('A buyout is confirmed by a document of kind "buyout"');
        await owners.getArtist(input.sellerArtistId);
        // Older splits may still hold an artist id that was merged into the seller (D-074, D-095).
        const idx = await owners.artistIndex();
        const seller = idx.get(input.sellerArtistId)?.id ?? input.sellerArtistId;
        const sellerArtistIds = [...idx].filter(([, v]) => v.id === seller).map(([k]) => k);
        return splitsRaw.buyout({ ...input, effectiveFrom: floorToMonth(input.effectiveFrom), sellerArtistIds });
      });
    },
    /** Creates a participation; its start and end are floored to the month start (M52, D-130). */
    async createParticipation(input: ParticipationInput, viewer: Viewer = ALL_VIEWER) {
      await checkRowWrite(viewer, [input.isrc], [input.documentId]);
      return db.transaction(async () => {
        const validFrom = floorToMonth(input.validFrom);
        const validTo = floorEnd(validFrom, input.validTo);
        await checkSplitDocument(input.documentId);
        const idx = await owners.artistIndex();
        const canon = (id: string) => idx.get(id)?.id ?? id;
        await owners.getArtist(input.artistId);
        if (input.fromArtistId) await owners.getArtist(input.fromArtistId);
        return splitsRaw.createParticipation({
          ...input,
          artistId: canon(input.artistId),
          fromArtistId: input.fromArtistId ? canon(input.fromArtistId) : null,
          validFrom,
          validTo,
        });
      });
    },
    /** Ends a participation; the end date is floored to the month start (D-130). */
    async closeParticipation(id: string, validTo: string, viewer: Viewer = ALL_VIEWER) {
      if (viewer.kind !== 'all') await checkRowWrite(viewer, [(await splitsRaw.getParticipation(id)).isrc], []);
      return db.transaction(async () => {
        const p = await splitsRaw.getParticipation(id);
        return splitsRaw.closeParticipation(id, floorEnd(p.validFrom, validTo) ?? validTo);
      });
    },
    /**
     * Participations with pseudonyms, owner ids and document status. D-285 (P16): `q` keeps a row whose ISRC (without
     * dashes and spaces), track title (the meta of D-238 or a catalog row), pseudonym or source pseudonym holds it;
     * `document` keeps `approved`, `unconfirmed` (attached, not approved) or `none` (no document or a missing one).
     */
    async listParticipations(
      filter: { isrc?: string; artistId?: string; q?: string; document?: 'approved' | 'unconfirmed' | 'none'; limit?: number; offset?: number } = {},
      viewer: Viewer = ALL_VIEWER,
    ) {
      // a viewer of some labels (D-171): the rows on the ISRCs of the ISRC rule
      const mayTouch = await scopeOf(viewer).isrcFilter();
      return db.snapshot(async () => {
        const idx = await owners.artistIndex();
        const statusOf = (p: { documentId: string | null }, statuses: ReadonlyMap<string, string>) =>
          p.documentId ? (statuses.get(p.documentId) ?? 'missing') : 'missing';
        let list = (await splits.listParticipations({
          ...(filter.isrc ? { isrc: filter.isrc } : {}),
          ...(filter.artistId ? { artistId: filter.artistId } : {}),
        })).filter((p) => mayTouch(p.isrc));
        const needle = (filter.q ?? '').trim().toLocaleLowerCase('ru');
        if (needle !== '') {
          const isrcNeedle = needle.replace(/[-\s]/g, '');
          const isrcs = [...new Set(list.map((p) => p.isrc))];
          const meta = isrcs.length > 0 ? await owners.trackMeta.of(isrcs) : [];
          const titles = new Map<string, string[]>();
          const addTitle = (isrc: string, t: string | null | undefined) => {
            if (t) (titles.get(isrc) ?? titles.set(isrc, []).get(isrc))?.push(t.toLocaleLowerCase('ru'));
          };
          for (const m of meta) addTitle(m.isrc, m.title);
          for (const t of isrcs.length > 0 ? await owners.listTracks({ isrcs }) : []) if (t.isrc) addTitle(t.isrc, t.title);
          const has = (x: string | null | undefined) => (x ?? '').toLocaleLowerCase('ru').includes(needle);
          list = list.filter(
            (p) =>
              (isrcNeedle !== '' && p.isrc.toLocaleLowerCase('ru').replace(/[-\s]/g, '').includes(isrcNeedle)) ||
              (titles.get(p.isrc) ?? []).some((t) => t.includes(needle)) ||
              has(idx.get(p.artistId)?.pseudonym) ||
              (p.fromArtistId !== null && has(idx.get(p.fromArtistId)?.pseudonym)),
          );
        }
        if (filter.document) {
          const all = await owners.documentStatuses([...new Set(list.flatMap((p) => (p.documentId ? [p.documentId] : [])))]);
          const want = filter.document;
          list = list.filter((p) => {
            const st = statusOf(p, all);
            return want === 'approved' ? st === 'approved' : want === 'none' ? st === 'missing' : st !== 'approved' && st !== 'missing';
          });
        }
        const page =
          filter.limit === undefined && filter.offset === undefined
            ? list
            : list.slice(filter.offset ?? 0, (filter.offset ?? 0) + (filter.limit ?? list.length));
        const statuses = await owners.documentStatuses(
          page.map((p) => p.documentId).filter((d): d is string => !!d),
        );
        return {
          total: list.length,
          items: page.map((p) => ({
            ...p,
            documentStatus: statusOf(p, statuses),
            pseudonym: idx.get(p.artistId)?.pseudonym ?? '?',
            ownerId: idx.get(p.artistId)?.ownerId ?? null,
            fromPseudonym: p.fromArtistId ? (idx.get(p.fromArtistId)?.pseudonym ?? '?') : null,
          })),
        };
      });
    },
    /** The own labels with their Believe strings and accounts (D-232: no rules). */
    listLabels() {
      return labels.listLabels();
    },
    /**
     * `POST /splits/query` (D-283, P15): every split and every participation of some ISRCs (any period), with the
     * pseudonyms, owners and document statuses, one entry per asked ISRC in ISRC order; an ISRC without either is
     * absent (as an unknown one). A read: no money. A viewer of some labels gets the ISRCs of the ISRC rule (another book's ISRC
     * is absent).
     */
    async splitsOf(isrcsRaw: string[], viewer: Viewer = ALL_VIEWER) {
      const mayTouch = await scopeOf(viewer).isrcFilter();
      const isrcs = [...new Set(isrcsRaw.map(assertIsrc))].sort().filter((i) => mayTouch(i));
      if (isrcs.length === 0) return { items: [] };
      return db.snapshot(async () => {
        // D-322: the effective shares with the buyout marks (the signed share) and the stored version of a piece
        const list = await marks(await splits.listSplits({ isrcs }));
        const parts = await splits.listParticipations({ isrcs });
        const idx = await owners.artistIndex();
        const statuses = await owners.documentStatuses([
          ...new Set([...list, ...parts].flatMap((x) => (x.documentId ? [x.documentId] : []))),
        ]);
        const statusOf = (id: string | null) => (id ? (statuses.get(id) ?? 'missing') : 'missing');
        const byFrom = (a: { validFrom: string; id: string }, b: { validFrom: string; id: string }) =>
          a.validFrom < b.validFrom ? -1 : a.validFrom > b.validFrom ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        const known = new Set([...list.map((x) => x.isrc), ...parts.map((x) => x.isrc)]);
        return {
          items: isrcs.filter((i) => known.has(i)).map((isrc) => ({
            isrc,
            splits: list
              .filter((s) => s.isrc === isrc)
              .sort(byFrom)
              .map((s) => ({
                ...s,
                documentStatus: statusOf(s.documentId),
                shares: s.shares.map((x) => ({
                  ...x,
                  pseudonym: idx.get(x.artistId)?.pseudonym ?? '?',
                  ownerId: idx.get(x.artistId)?.ownerId ?? null,
                })),
              })),
            participations: parts
              .filter((p) => p.isrc === isrc)
              .sort(byFrom)
              .map((p) => ({
                ...p,
                documentStatus: statusOf(p.documentId),
                pseudonym: idx.get(p.artistId)?.pseudonym ?? '?',
                ownerId: idx.get(p.artistId)?.ownerId ?? null,
                fromPseudonym: p.fromArtistId ? (idx.get(p.fromArtistId)?.pseudonym ?? '?') : null,
              })),
          })),
        };
      });
    },
    /** Splits with artist names and document status, for the splits page. */
    async listSplits(filter: {
      isrc?: string;
      artistId?: string;
      limit?: number;
      offset?: number;
      /** `unconfirmed`: the document is missing or not approved. */
      status?: 'unconfirmed';
    }, viewer: Viewer = ALL_VIEWER) {
      // a viewer of some labels (D-171): the rows on the ISRCs of the ISRC rule
      const mayTouch = await scopeOf(viewer).isrcFilter();
      return db.snapshot(async () => {
        const list = (await splits.listSplits({
          ...(filter.isrc ? { isrc: filter.isrc } : {}),
          ...(filter.artistId ? { artistId: filter.artistId } : {}),
        })).filter((s) => mayTouch(s.isrc));
        const idx = await owners.artistIndex();
        const statuses = await owners.documentStatuses(
          list.map((s) => s.documentId).filter((d): d is string => !!d),
        );
        const withStatus = list.map((s) => ({
          s,
          documentStatus: s.documentId ? (statuses.get(s.documentId) ?? 'missing') : 'missing',
        }));
        const kept =
          filter.status === 'unconfirmed'
            ? withStatus.filter((x) => x.documentStatus !== 'approved')
            : withStatus;
        const from = filter.offset ?? 0;
        // D-322: the marks of the rows of the page (the signed share of a bought row, the stored version of a piece)
        const page = kept.slice(from, from + (filter.limit ?? 200));
        const marked = await marks(page.map((x) => x.s));
        const pageRows = page.map((x, i) => ({ s: marked[i] as (typeof marked)[number], documentStatus: x.documentStatus }));
        return {
          total: kept.length,
          items: pageRows.map(({ s, documentStatus }) => ({
            ...s,
            documentStatus,
            shares: s.shares.map((x) => ({
              ...x,
              pseudonym: idx.get(x.artistId)?.pseudonym ?? '?',
              ownerId: idx.get(x.artistId)?.ownerId ?? null,
            })),
          })),
        };
      });
    },
  };
  return api;
}
