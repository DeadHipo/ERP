/**
 * D-319: the participations of the ERP whose pseudonym stands in the split of zero-erp on the same ISRC. With
 * `ZERO_SPLITS_FILE` such a participation wins over the row of zero-erp (D-303 drops the row, D-126): the person is
 * paid by the ERP's own rule, and an MC carve taken from the artist pool comes on top of zero-erp's own MC row.
 *
 *   npx tsx packages/backend/scripts/zero-sync/drop-participations-in-zero.ts <splits-history.jsonl> [--apply] [--org <id>]
 *
 * For every participation in force this month whose pseudonym is in the zero-erp version in force this month:
 * `since` = the first month of the unbroken run of zero-erp versions (up to now) that name the pseudonym.
 *   - `since` ≤ the start of the participation → the participation is deleted (zero-erp names the person all along);
 *   - else → it is closed at `since` (its months before zero-erp named the person keep their money).
 * Dry run by default. `--apply` first writes every row as it is to `<dir of the download>/participations/
 * participations-<timestamp>.json` (the way back), then deletes / closes through the facade. Participations whose
 * pseudonym is not in the current zero-erp split are left. Restart the API after it (the download is cached per file).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { normalizeIsrc } from '../../src/shared/identifiers';
import { todayIso } from '../../src/shared/dates';

const args = process.argv.slice(2);
const ORG = takeOrgArgument(args);
const apply = args.includes('--apply');
const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--org');
if (!file) {
  console.error('usage: drop-participations-in-zero.ts <splits-history.jsonl> [--apply] [--org <id>]');
  process.exit(1);
}

interface Version {
  version: number;
  status: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  participants: { participantId: string | null; sharePercent: string; isLabelShare: boolean }[];
}
const month = `${todayIso().slice(0, 7)}-01`;
const monthOf = (iso: string) => (iso < '1970-02' ? '1970-01-01' : `${iso.slice(0, 7)}-01`);
/** ISRC → the versions up to this month (start month → zero participant ids with a share above 0), oldest first. */
const zero = new Map<string, { from: string; ids: Set<string> }[]>();
for (const l of readFileSync(resolve(file), 'utf8').split('\n')) {
  if (!l.trim()) continue;
  const x = JSON.parse(l) as { isrc: string | null; splits: Version[] };
  if (!x.isrc) continue;
  const byMonth = new Map<string, Version>();
  for (const v of x.splits
    .filter((v) => v.status === 'current' || v.status === 'superseded')
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || a.version - b.version))
    byMonth.set(monthOf(v.effectiveFrom), v); // of two in one month the later wins (as zero-splits-source.ts)
  const runs = [...byMonth]
    .filter(([from]) => from <= month)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([from, v]) => ({
      from,
      ids: new Set(v.participants.filter((p) => !p.isLabelShare && p.participantId && Number(p.sharePercent) > 0).map((p) => p.participantId as string)),
    }));
  if (runs.length > 0) zero.set(normalizeIsrc(x.isrc), runs);
}

const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 5000, sources: stack.sources, defaultBook: stack.book });
try {
  const index = await f.modules.owners.artistIndex();
  const res = (id: string) => index.get(id)?.id ?? id;
  const participantsOf = new Map<string, Set<string>>(); // pseudonym → its zero participant ids
  for (const m of await f.modules.links.zeroParticipants()) {
    const a = res(m.artistId);
    participantsOf.set(a, (participantsOf.get(a) ?? new Set()).add(m.zeroParticipantId));
  }
  /** The first month of the unbroken run of versions up to now naming the pseudonym; null if the current one does not. */
  const sinceOf = (isrc: string, artistId: string): string | null => {
    const runs = zero.get(isrc);
    const ids = participantsOf.get(artistId);
    if (!runs || !ids) return null;
    const names = (r: { ids: Set<string> }) => [...ids].some((id) => r.ids.has(id));
    let since: string | null = null;
    for (let i = runs.length - 1; i >= 0 && names(runs[i] as { ids: Set<string> }); i--) since = (runs[i] as { from: string }).from;
    return since;
  };
  const all = await f.modules.splits.listParticipations();
  const plan = all
    .filter((p) => p.validFrom <= month && (!p.validTo || p.validTo > month))
    .map((p) => ({ p, since: sinceOf(p.isrc, res(p.artistId)) }))
    .filter((x): x is { p: (typeof all)[number]; since: string } => x.since !== null)
    .map((x) => ({ ...x, action: x.since <= x.p.validFrom ? ('delete' as const) : ('close' as const) }));
  const byNick = new Map<string, { delete: number; close: Map<string, number> }>();
  for (const { p, since, action } of plan) {
    const nick = index.get(p.artistId)?.pseudonym ?? '?';
    const g = byNick.get(nick) ?? { delete: 0, close: new Map<string, number>() };
    if (action === 'delete') g.delete++;
    else g.close.set(since, (g.close.get(since) ?? 0) + 1);
    byNick.set(nick, g);
  }
  const del = plan.filter((x) => x.action === 'delete');
  const close = plan.filter((x) => x.action === 'close');
  console.log(`participations ${all.length}; in force ${month} with the pseudonym in the zero-erp split in force: ${plan.length} (delete ${del.length}, close ${close.length})`);
  for (const [nick, g] of [...byNick].sort((a, b) => a[0].localeCompare(b[0])))
    console.log(`  ${nick}: ${g.delete ? `delete ${g.delete}` : ''}${g.delete && g.close.size ? ', ' : ''}${[...g.close].map(([m, n]) => `close ${n} at ${m}`).join(', ')}`);
  if (!apply) {
    console.log('dry run: nothing changed (--apply to write)');
  } else if (plan.length > 0) {
    const dir = join(dirname(resolve(file)), 'participations');
    mkdirSync(dir, { recursive: true });
    const backup = join(dir, `participations-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    writeFileSync(backup, JSON.stringify({ at: new Date().toISOString(), reason: 'D-319', rows: plan.map((x) => ({ action: x.action, since: x.since, row: x.p })) }, null, 1));
    console.log(`the rows as they were → ${backup}`);
    for (const { p, since } of close) await f.closeParticipation(p.id, since);
    const n = await f.modules.splits.deleteParticipations(del.map((x) => x.p.id));
    console.log(`closed ${close.length}, deleted ${n}`);
  }
} finally {
  await stack.close();
}
