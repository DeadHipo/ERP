import { AppError, NotFoundError, ValidationError } from '../shared/errors';
import { ALL_VIEWER, type Viewer } from './viewer';
import type { artistViewApi } from './artist-view';

type ArtistViewApi = ReturnType<typeof artistViewApi>;
import { Decimal } from '../shared/money';
import type { LinksService, ZeroParticipantRow } from '../modules/links';
import type { FacadeContext } from './context';

// D-302: the participants of the splits of zero-erp (the main source of the splits by ISRC) → the pseudonyms of the
// ERP. The links module only stores the decision; here the pseudonym is checked and resolved through a merge. The
// money never reads it (calculate(), the layers and the scope do not know the table).

export interface ZeroParticipantDecision {
  zeroParticipantId: string;
  zeroName: string;
  artistId: string;
  source: ZeroParticipantRow['source'];
}

type ArtistBalanceOf = ArtistViewApi['artistBalance'];

export function zeroMapApi(ctx: FacadeContext, m: { links: LinksService; artistBalance: ArtistBalanceOf }) {
  const { owners, db, settlements } = ctx;
  const { links } = m;
  return {
    /** Every decision with the pseudonym as it is now (a merged pseudonym reads as its survivor). */
    async zeroParticipantMap() {
      const [rows, index] = await db.snapshot(() => Promise.all([links.zeroParticipants(), owners.artistIndex()]));
      return rows.map((r) => {
        const a = index.get(r.artistId);
        return { ...r, artistId: a?.id ?? r.artistId, pseudonym: a?.pseudonym ?? null, ownerId: a?.ownerId ?? null };
      });
    },

    /**
     * D-304: the balance of the pseudonym a participant of zero-erp maps to, for the artist card of zero-erp: its
     * position and the gate of `artistBalance` (the same numbers). `404 zero_participant_unmapped` without a map row.
     */
    async zeroParticipantBalance(zeroParticipantId: string, labelId?: string, viewer: Viewer = ALL_VIEWER, opts: { detail?: boolean } = {}) {
      const row = (await links.zeroParticipants()).find((r) => r.zeroParticipantId === zeroParticipantId);
      if (!row) throw new AppError(`The participant ${zeroParticipantId} of zero-erp has no pseudonym`, 404, 'zero_participant_unmapped');
      const artistId = (await owners.artistIndex()).get(row.artistId)?.id ?? row.artistId;
      const b = await m.artistBalance(artistId, {}, labelId, viewer);
      const head = {
        zeroParticipantId,
        artistId: b.artistId,
        pseudonym: b.pseudonym,
        label: b.label,
        position: b.total.position ?? new Decimal(0),
        payout: b.payout,
      };
      if (!opts.detail) return head;
      // D-307: the breakdown of the same balance; the operations are the pseudonym's own (of the book of the view)
      const ids = new Set([artistId, ...[...(await owners.artistIndex())].filter(([, a]) => a.id === artistId).map(([id]) => id)]);
      const [titles, ops] = await Promise.all([
        owners.listTracks({ isrcs: b.tracks.map((t) => t.isrc) }),
        Promise.all([...ids].map((id) => settlements.listOperations({ artistId: id }))).then((x) => x.flat()),
      ]);
      const titleOf = new Map(titles.map((t) => [t.isrc, t.title]));
      const pending = new Set(b.pendingOperations.map((o) => o.operationId));
      return {
        ...head,
        detail: {
          settlement: b.settlement,
          waiting: b.total.waiting,
          waitingBreakdown: b.period.waitingBreakdown,
          tracks: b.tracks
            .map((t) => ({ isrc: t.isrc, title: titleOf.get(t.isrc) ?? null, net: t.net, earned: t.amount, waiting: t.waiting }))
            .sort((x, y) => new Decimal(y.earned).add(y.waiting).cmp(new Decimal(x.earned).add(x.waiting))),
          publishing: b.publishing,
          operations: ops
            .filter((o) => o.active && (!b.label || o.labelId === b.label.id))
            .sort((x, y) => y.date.localeCompare(x.date) || x.id.localeCompare(y.id))
            .map((o) => ({ id: o.id, date: o.date, kind: o.kind, area: o.area, labelId: o.labelId, amount: new Decimal(o.amountCents).div(100), counted: !pending.has(o.id), comment: o.comment })),
          advances: b.positions.filter((p) => ids.has(p.artistId)),
          ads: b.ads,
        },
      };
    },

    /**
     * Writes decisions in one transaction, all or nothing. A pseudonym the registry does not know is `404`; a merged one
     * is stored as its survivor. A `manual` decision is never replaced by a found one (`name_isrc`, `name`): those are
     * skipped and counted.
     */
    async setZeroParticipants(decisions: readonly ZeroParticipantDecision[], decidedBy: string) {
      if (!decidedBy.trim()) throw new ValidationError('decidedBy is required', undefined, 'operator_required');
      return db.transaction(async () => {
        const [index, existing] = await Promise.all([owners.artistIndex(), links.zeroParticipants()]);
        const manual = new Set(existing.filter((r) => r.source === 'manual').map((r) => r.zeroParticipantId));
        const before = new Map(existing.map((r) => [r.zeroParticipantId, r]));
        let written = 0;
        let unchanged = 0;
        let keptManual = 0;
        for (const d of decisions) {
          const a = index.get(d.artistId);
          if (!a) throw new NotFoundError('Artist', d.artistId);
          if (d.source !== 'manual' && manual.has(d.zeroParticipantId)) {
            keptManual++;
            continue;
          }
          const old = before.get(d.zeroParticipantId);
          if (old && old.artistId === a.id && old.source === d.source && old.zeroName === d.zeroName) {
            unchanged++;
            continue;
          }
          await links.setZeroParticipant({ zeroParticipantId: d.zeroParticipantId, zeroName: d.zeroName, artistId: a.id, source: d.source, decidedBy });
          written++;
        }
        return { written, unchanged, keptManual };
      });
    },
  };
}
