/**
 * The map «participant of zero-erp → pseudonym of the ERP» (D-302) from a download of `fetch-splits.ts`.
 *
 *   npx tsx packages/backend/scripts/zero-sync/load-participant-map.ts <splits-heads.json> [--history <splits-history.jsonl>] [--overrides <file.csv>] [--operator <login>] [--apply] [--org <id>]
 *
 * `--history` (D-303): the participants of the older versions too (a participant only in a superseded version has no
 * row in the heads), the download of `fetch-history.ts`.
 *
 * Reads the download and the ERP (the live pseudonyms, the splits and participations in force this month), proposes
 * the map (`participant-map.ts`) and writes two reports beside the download: `participant_map.csv` (every decision) and
 * `participant_unresolved.csv` (the participants without a pseudonym: new artists or a decision of the operator).
 * Dry run by default; `--apply` writes the decisions through the facade in one transaction. Idempotent; a `manual`
 * decision already stored is never replaced by a found one. `--overrides`: a csv `zero_participant_id;artist_id`
 * (the operator's decisions, stored as `manual`). Nothing is read from or written to zero-erp.
 */
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { parseCsv } from '../../src/shared/csv';
import { todayIso } from '../../src/shared/dates';
import { normalizeIsrc } from '../../src/shared/identifiers';
import { proposeParticipantMap, type ZeroSplitRow } from './participant-map';

const args = process.argv.slice(2);
const ORG = takeOrgArgument(args);
const apply = args.includes('--apply');
const valueOf = (flag: string) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};
const operator = valueOf('--operator') ?? 'loader';
const overridesFile = valueOf('--overrides');
const historyFile = valueOf('--history');
const file = args.find((a, i) => !a.startsWith('--') && !['--operator', '--overrides', '--org', '--history'].includes(args[i - 1] ?? ''));
if (!file) {
  console.error('usage: load-participant-map.ts <splits-heads.json> [--overrides <file.csv>] [--operator <login>] [--apply] [--org <id>]');
  process.exit(1);
}

interface Download {
  rows: {
    trackIsrc: string | null;
    split: { participants: { participantId: string | null; isLabelShare: boolean; identity: { participantName: string } | null }[] } | null;
  }[];
}

const root = resolve(import.meta.dirname, '..', '..', '..', '..');
const dataDir = join(root, 'data');
const quote = (s: string | number) => `"${String(s).replace(/"/g, '""')}"`;

const download = JSON.parse(readFileSync(resolve(file), 'utf8')) as Download;
const rows: ZeroSplitRow[] = download.rows
  .filter((r) => r.trackIsrc && r.split)
  .map((r) => ({
    isrc: normalizeIsrc(r.trackIsrc),
    participants: (r.split?.participants ?? []).map((p) => ({ id: p.participantId ?? '', name: p.identity?.participantName ?? '', isLabelShare: p.isLabelShare })),
  }));

if (historyFile) {
  type Version = { participants: { participantId: string | null; isLabelShare: boolean; identity: { participantName: string } | null }[] };
  for (const line of readFileSync(resolve(historyFile), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const t = JSON.parse(line) as { isrc: string | null; splits: Version[] };
    if (!t.isrc) continue;
    for (const v of t.splits)
      rows.push({
        isrc: normalizeIsrc(t.isrc),
        participants: v.participants.map((p) => ({ id: p.participantId ?? '', name: p.identity?.participantName ?? '', isLabelShare: p.isLabelShare })),
      });
  }
}

const overrides = new Map<string, string>();
if (overridesFile) {
  let header = true;
  for await (const rec of parseCsv(createReadStream(resolve(overridesFile)), ';')) {
    if (header) {
      header = false;
      continue;
    }
    const [zid, aid] = rec.map((v) => v.trim());
    if (zid && aid) overrides.set(zid, aid);
  }
}

// the map is matched against the module's own splits, never against the splits read from zero-erp (D-303)
process.env.ZERO_SPLITS_FILE = '';
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 5000, sources: stack.sources, defaultBook: stack.book });
try {
  const index = await f.modules.owners.artistIndex();
  const artists = [...index].filter(([id, a]) => a.id === id).map(([, a]) => ({ id: a.id, pseudonym: a.pseudonym }));
  const isrcs = [...new Set(rows.map((r) => r.isrc))];
  // D-321: who is signed on the ISRC (no buyout overlay); the map is written from it
  const splits = await f.modules.splits.index({ isrcs });
  const today = `${todayIso().slice(0, 7)}-01`;
  const erpOnIsrc = new Map<string, Set<string>>();
  for (const isrc of isrcs) {
    const at = splits.at(isrc, today);
    const parts = splits.participationsAt(isrc, today);
    if (!at && parts.length === 0) continue;
    const ids = new Set<string>();
    for (const s of at?.shares ?? []) ids.add(index.get(s.artistId)?.id ?? s.artistId);
    for (const p of parts) ids.add(index.get(p.artistId)?.id ?? p.artistId);
    erpOnIsrc.set(isrc, ids);
  }
  for (const aid of overrides.values()) if (!index.has(aid)) throw new Error(`override: unknown pseudonym ${aid}`);

  const { decisions, unresolved } = proposeParticipantMap({ rows, artists, erpOnIsrc, overrides });
  const out = dirname(resolve(file));
  const pseudonym = (id: string) => index.get(id)?.pseudonym ?? '';
  writeFileSync(
    join(out, 'participant_map.csv'),
    `\uFEFF${['zero_participant_id;zero_name;artist_id;pseudonym;source', ...decisions.map((d) => [d.zeroParticipantId, d.zeroName, d.artistId, pseudonym(d.artistId), d.source].map(quote).join(';'))].join('\n')}\n`,
  );
  writeFileSync(
    join(out, 'participant_unresolved.csv'),
    `\uFEFF${['zero_participant_id;zero_name;reason;candidates;isrcs;isrcs_in_erp', ...unresolved.map((u) => [u.zeroParticipantId, u.zeroName, u.reason, u.candidates.map((c) => `${pseudonym(c)} (${c})`).join(', '), u.isrcs, u.isrcsInErp].map(quote).join(';'))].join('\n')}\n`,
  );
  const bySource = decisions.reduce<Record<string, number>>((a, d) => ({ ...a, [d.source]: (a[d.source] ?? 0) + 1 }), {});
  const shared = new Map<string, string[]>();
  for (const d of decisions) shared.set(d.artistId, [...(shared.get(d.artistId) ?? []), d.zeroName]);
  const result = apply ? await f.setZeroParticipants(decisions, operator) : null;
  console.log(
    JSON.stringify(
      {
        mode: apply ? 'apply' : 'dry-run',
        isrcs: isrcs.length,
        isrcsInErp: erpOnIsrc.size,
        participants: decisions.length + unresolved.length,
        decisions: bySource,
        unresolved: { none: unresolved.filter((u) => u.reason === 'none').length, ambiguous: unresolved.filter((u) => u.reason === 'ambiguous').length, onlyOnTracksMissingInErp: unresolved.filter((u) => u.isrcsInErp === 0).length },
        onePseudonymSeveralParticipants: [...shared].filter(([, v]) => v.length > 1).map(([id, v]) => ({ pseudonym: pseudonym(id), zero: v })),
        written: result,
        reports: out,
      },
      null,
      2,
    ),
  );
} finally {
  await stack.close();
}
