/**
 * D-346: a plan of publishing-term changes applied through the facade, in order (dry run by default).
 *
 *   npx tsx packages/backend/scripts/pubv2/apply-terms.ts <plan.json> [--apply] [--operator <login>] [--org <id>]
 *
 * The plan is a list of steps on owners (by an artist pseudonym or an owner id):
 *   { "pseudonym": "LDRR", "cancel": "all" | "after:<YYYY-MM-DD>", "reason": "…" }  cancel the owner's latest terms
 *       (all of them, or those starting after the date), newest first, as `POST /publishing-v2/terms/:id/cancel`
 *   { "pseudonym": "LDRR", "set": [{ "percent": "0", "validFrom": "2000-01-01", "basis": "…" }, …] }
 *       new terms in date order, as `POST /publishing-v2/terms`
 * A step on an owner that is a label, or a set that would overlap, stops the run before anything is written (the
 * dry run walks the same checks on the terms as read). With `--apply` everything runs in one transaction.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openFacade } from '../../src/facade';
import { connectOrg, takeOrgArgument } from '../../src/connect-sources';

interface Step {
  pseudonym?: string;
  ownerId?: string;
  cancel?: 'all' | `after:${string}`;
  reason?: string;
  set?: { percent: string; validFrom: string; basis?: string; documentId?: string | null }[];
}

const ORG = takeOrgArgument();
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const opIdx = args.indexOf('--operator');
const operator = opIdx >= 0 ? args[opIdx + 1]! : 'script:apply-terms';
const planPath = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--operator' && args[i - 1] !== '--org');
if (!planPath) throw new Error('usage: apply-terms.ts <plan.json> [--apply]');
const plan = JSON.parse(readFileSync(resolve(planPath), 'utf8')) as Step[];

const dataDir = join(resolve(import.meta.dirname, '..', '..', '..', '..'), 'data');
const stack = await connectOrg({ dataDir, org: ORG });
const f = openFacade({ db: stack.db, orgId: stack.orgId, dataDir, payoutThresholdCents: 10000, sources: stack.sources, defaultBook: stack.book });

try {
  const artists = await f.modules.owners.artistIndex();
  const byName = new Map<string, string>();
  for (const a of artists.values()) if (a.ownerId) byName.set(a.pseudonym.trim().toLowerCase(), a.ownerId);
  const ownerOf = (s: Step) => {
    const id = s.ownerId ?? byName.get((s.pseudonym ?? '').trim().toLowerCase());
    if (!id) throw new Error(`no owner for ${s.pseudonym ?? s.ownerId}`);
    return id;
  };

  const run = async (write: boolean) => {
    const live = new Map<string, { id: string; percent: string; validFrom: string; validTo: string | null }[]>();
    for (const t of await f.modules.links.ownerTerms()) {
      if (t.isrc) continue;
      live.set(t.ownerId, [...(live.get(t.ownerId) ?? []), { id: t.id, percent: t.percent, validFrom: t.validFrom, validTo: t.validTo }]);
    }
    let cancelled = 0;
    let created = 0;
    for (const s of plan) {
      const ownerId = ownerOf(s);
      const terms = (live.get(ownerId) ?? []).sort((a, b) => b.validFrom.localeCompare(a.validFrom));
      const who = s.pseudonym ?? ownerId;
      if (s.cancel) {
        const after = s.cancel === 'all' ? '' : s.cancel.slice('after:'.length);
        const drop = terms.filter((t) => t.validFrom > after);
        for (const t of drop) {
          console.log(`${who}: cancel ${t.percent} % from ${t.validFrom}`);
          if (write) await f.cancelPublishingTerm(t.id, operator, s.reason ?? 'D-346');
          cancelled++;
        }
        live.set(ownerId, terms.filter((t) => !drop.includes(t)));
      }
      for (const n of s.set ?? []) {
        const last = (live.get(ownerId) ?? []).reduce((m, t) => (t.validFrom > m ? t.validFrom : m), '');
        if (last && last >= n.validFrom) throw new Error(`${who}: a term already starts on ${last}, not before ${n.validFrom}`);
        const prev = (live.get(ownerId) ?? []).find((t) => t.validTo === null);
        console.log(`${who}: ${prev ? `${prev.percent} % from ${prev.validFrom} -> ` : ''}${n.percent} % from ${n.validFrom}`);
        if (write) {
          await f.setPublishingTerm(
            { ownerId, percent: n.percent, validFrom: n.validFrom, documentId: n.documentId ?? null, basis: n.basis ?? null },
            operator,
          );
        }
        if (prev) prev.validTo = n.validFrom;
        live.set(ownerId, [...(live.get(ownerId) ?? []), { id: 'new', percent: n.percent, validFrom: n.validFrom, validTo: null }]);
        created++;
      }
    }
    console.log(`${write ? 'applied' : 'dry run'}: ${cancelled} cancelled, ${created} created`);
  };

  if (apply) await stack.db.transaction(() => run(true));
  else await run(false);
} finally {
  await stack.close?.();
  process.exit(0);
}
