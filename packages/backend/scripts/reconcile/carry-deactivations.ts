/**
 * D-345: carry the deactivations of the operations of Main from the store before a reload onto the operations of the
 * reload. The marker `mvp:main:<row>` names a row number, and the rows of Main move between versions; an operation is
 * therefore matched by its content: the pseudonym, the kind, the amount, the date and the text of its comment after
 * the marker. A deactivated operation of the old store whose content matches one active operation of the reload (and
 * only one) deactivates it with the old reason; every other one is listed. Dry run by default.
 *
 * The list of the old store is read from a JSON file written before the reset:
 *
 *   docker exec royalty-erp-postgres-1 psql -U erp -d erp -At -c "select json_agg(json_build_object('artistId',
 *     artist_id, 'kind', kind, 'amountCents', amount_cents, 'date', date, 'comment', comment, 'reason',
 *     deactivated_reason)) from settlements.operations where comment like 'mvp:main:%' and deactivated_at is not null"
 *     > <MVP_LOAD_DIR>/main/deactivated-before.json
 *   MVP_LOAD_DIR=… npx tsx packages/backend/scripts/reconcile/carry-deactivations.ts [--apply]
 */
import { join } from 'node:path';
import { bootstrap, flag, money, MVP, readJson } from '../mvp/compare-common';

interface Old { artistId: string | null; kind: string; amountCents: number; date: string; comment: string; reason: string | null }
const apply = flag('apply');
const text = (c: string) => c.replace(/^mvp:main:(review:)?\d+(:\d+)?\s*/, '').trim();
const keyOf = (o: { artistId: string | null; kind: string; amountCents: number; date: string; comment: string }) =>
  [o.artistId ?? '', o.kind, o.amountCents, o.date.slice(0, 10), text(o.comment)].join('|');

const old = readJson<Old[] | null>(join(MVP, 'main', 'deactivated-before.json')) ?? [];
const b = await bootstrap();
try {
  const ops = (await b.settlements.allOperations()).filter((o) => o.active && /^mvp:main:/.test(o.comment));
  const byKey = new Map<string, typeof ops>();
  for (const o of ops) byKey.set(keyOf(o), [...(byKey.get(keyOf(o)) ?? []), o]);
  let done = 0;
  let cents = 0;
  for (const o of old) {
    const hit = byKey.get(keyOf(o)) ?? [];
    if (hit.length !== 1) {
      console.log(`not carried (${hit.length} matches): ${o.kind} ${money(o.amountCents / 100)} ${o.date} ${text(o.comment).slice(0, 60)}`);
      continue;
    }
    const op = hit[0]!;
    console.log(`carry: ${op.kind} ${money(op.amountCents / 100)} ${op.date} ${op.comment.slice(0, 70)}`);
    if (apply) await b.f.deactivateOperation(op.id, `D-345: carried over from before the reload: ${o.reason ?? ''}`.trim());
    byKey.delete(keyOf(o));
    done++;
    cents += op.amountCents;
  }
  console.log(`${apply ? 'deactivated' : 'to deactivate'}: ${done} of ${old.length}, ${money(cents / 100)}${apply ? '' : '; dry run, nothing written'}`);
} finally {
  await b.close();
}
