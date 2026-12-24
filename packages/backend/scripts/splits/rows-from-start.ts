/**
 * D-353: a pseudonym that came into the split of a track with a later version gets its share from the start of the
 * track (the team's rule for MCs: «MC получает долю с начала трека, она вычитается у артистов»). For every ISRC where
 * a pseudonym of the plan is absent from the first version and present in the next one, the rows of that next version
 * are put in force from the start of the first one through the facade (`changeSplit`: the first version stays as an
 * empty period, the history is kept). An ISRC with more than one version before the pseudonym appears is left for
 * the operator and printed. A participation of a pseudonym of the new rows in that period gives way to its row
 * (deleted, kept in the report: the migration-only delete of D-137).
 *
 *   npx tsx packages/backend/scripts/splits/rows-from-start.ts <plan.json> [--apply] [--operator <login>] [--org <id>]
 *
 * plan.json: { "documentTitle": "…", "fileRef": "…", "pseudonyms": ["…"], "skipIsrcs": ["…"], "from": "YYYY-MM-01" }
 * (`from`: the rows act from that date instead of the start of the track). The document is a
 * `label_decision` created and approved on the first apply. Dry run by default; `--apply` writes all or nothing.
 * Idempotent: a track already changed has the pseudonym in its first live version.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';

interface Plan {
  documentTitle: string;
  fileRef: string;
  pseudonyms: string[];
  skipIsrcs?: string[];
  /** Instead of the start of the track: the rows act from this date (inside the first version). */
  from?: string;
  /** The decision named in the note of the new versions (D-353 by default). */
  decision?: string;
}

const args = process.argv.slice(2);
const ORG = takeOrgArgument(args);
const apply = args.includes('--apply');
const opIdx = args.indexOf('--operator');
const operator = opIdx >= 0 ? args[opIdx + 1]! : 'script:rows-from-start';
const planPath = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--operator' && args[i - 1] !== '--org');
if (!planPath) {
  console.error('usage: rows-from-start.ts <plan.json> [--apply] [--operator <login>] [--org <id>]');
  process.exit(1);
}
const plan = JSON.parse(readFileSync(planPath, 'utf8')) as Plan;
const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 10000, sources: stack.sources, defaultBook: stack.book });

try {
  const owners = f.modules.owners;
  const index = await owners.artistIndex();
  const nameOf = (id: string) => index.get(id)?.pseudonym ?? id;
  const wanted = new Set(plan.pseudonyms.map((p) => p.trim().toLowerCase()));
  const ids = new Set([...index.values()].filter((a) => wanted.has(a.pseudonym.trim().toLowerCase())).map((a) => a.id));
  const skip = new Set(plan.skipIsrcs ?? []);
  const isrcs = new Set<string>();
  for (const id of ids) for (const s of await f.modules.splits.listSplits({ artistId: id })) isrcs.add(s.isrc);

  const todo: { isrc: string; from: string; until: string; who: string[]; rows: { artistId: string; percent: string; isMc: boolean }[]; was: string; now: string }[] = [];
  const left: { isrc: string; why: string }[] = [];
  const show = (rows: { artistId: string; percent: string; isMc?: boolean }[]) =>
    rows.map((r) => `${nameOf(r.artistId)} ${r.percent}${r.isMc ? '*' : ''}`).sort().join(', ');
  for (const isrc of [...isrcs].sort()) {
    // live versions only: an empty period (a version replaced from its first day) is history
    const versions = (await f.modules.splits.listSplits({ isrc })).filter((s) => s.validTo === null || s.validTo > s.validFrom).sort((a, b) => a.validFrom.localeCompare(b.validFrom));
    const first = versions[0];
    if (!first) continue;
    const late = [...ids].filter((id) => !first.shares.some((r) => r.artistId === id) && versions.some((v) => v.shares.some((r) => r.artistId === id)));
    if (late.length === 0) continue;
    if (skip.has(isrc)) {
      left.push({ isrc, why: 'skipped by the plan' });
      continue;
    }
    const next = versions[1];
    if (!next || !late.every((id) => next.shares.some((r) => r.artistId === id)) || next.validFrom !== first.validTo) {
      left.push({ isrc, why: `more than one version before ${late.map(nameOf).join(', ')}: ${versions.map((v) => `${v.validFrom}: ${show(v.shares)}`).join(' ; ')}` });
      continue;
    }
    const from = plan.from ?? first.validFrom;
    if (from < first.validFrom || from >= next.validFrom) {
      left.push({ isrc, why: `the date ${from} is outside the first version ${first.validFrom}…${next.validFrom}` });
      continue;
    }
    todo.push({
      isrc,
      from,
      until: next.validFrom,
      who: late.map(nameOf),
      rows: next.shares.map((r) => ({ artistId: r.artistId, percent: r.percent, isMc: Boolean(r.isMc) })),
      was: show(first.shares),
      now: show(next.shares),
    });
  }
  for (const t of todo) console.log(`${t.isrc} ${t.from}…${t.until} [${t.who.join(', ')}]: ${t.was}  ->  ${t.now}`);
  for (const l of left) console.log(`left ${l.isrc}: ${l.why}`);

  const removed: Record<string, unknown>[] = [];
  if (apply && todo.length > 0) {
    await stack.db.transaction(async () => {
      const found = (await owners.listDocuments({ kind: 'label_decision', q: plan.documentTitle })).find((d) => d.title === plan.documentTitle);
      const created = found ?? (await owners.createDocument({ kind: 'label_decision', title: plan.documentTitle, requiresApproval: true, fileRef: plan.fileRef }));
      const doc = created.fileRef ? created : await owners.attachFile(created.id, plan.fileRef);
      const approved = doc.status === 'approved' ? doc : await owners.approveDocument(doc.id, operator);
      for (const t of todo) {
        // one or the other (D-126): a participation of a pseudonym of the new rows in the period gives way to its row
        const rowIds = new Set(t.rows.map((r) => r.artistId));
        const parts = (await f.modules.splits.listParticipations({ isrc: t.isrc })).filter(
          (p) => rowIds.has(p.artistId) && p.validFrom < t.until && (p.validTo === null || p.validTo > t.from),
        );
        removed.push(...parts.map((p) => ({ ...p, pseudonym: nameOf(p.artistId) })));
        await f.modules.splits.deleteParticipations(parts.map((p) => p.id));
        await f.changeSplit({ isrc: t.isrc, from: t.from, shares: t.rows, documentId: approved.id, note: `${plan.from ? `с ${plan.from}` : 'с начала трека'}: ${t.who.join(', ')} (${plan.decision ?? 'D-353'})` });
      }
    });
  }
  const out = join(dirname(resolve(planPath)), `${apply ? 'applied' : 'dry-run'}.json`);
  writeFileSync(out, JSON.stringify({ todo, left, removedParticipations: removed }, null, 1));
  console.log(`${apply ? 'APPLIED' : 'dry run'}: ${todo.length} tracks changed from their start, ${removed.length} participations gave way, ${left.length} left; ${out}`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await stack.close();
}
