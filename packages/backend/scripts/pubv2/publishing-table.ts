import type { Facade } from '../../src/facade';
import type { Db } from '../../src/shared/pg-db';
import { calculate } from '../../src/facade/calculation';
import { Decimal } from '../../src/shared/money';

/** The publishing of one owner + pseudonym as `calculate()` gives it: Σ author amount in B and waiting in C. */
export interface PublishingRow {
  owner: string;
  pseudonym: string;
  B: string;
  C: string;
}
export interface PublishingTable {
  total: string;
  label: string;
  table: Record<string, PublishingRow>;
}

/** D-287: the table the song-split scripts compare before and after; the key is `<ownerId>|<artistId>`. */
export async function publishingTable(f: Facade, db: Db): Promise<PublishingTable> {
  const calc = await calculate({ ...f.modules, db }, []);
  const ownerName = new Map((await f.modules.owners.listOwners()).map((o) => [o.id, o.name]));
  const artists = await f.modules.owners.artistIndex();
  const ZERO = new Decimal(0);
  const sums = new Map<string, { B: Decimal; C: Decimal }>();
  let label = ZERO;
  let total = ZERO;
  for (const p of calc.publishing) {
    total = total.add(p.payable);
    label = label.add(p.labelAmount);
    const key = `${p.ownerId ?? ''}|${p.artistId ?? ''}`;
    const s = sums.get(key) ?? { B: ZERO, C: ZERO };
    // a line without an owner waits whole (`writer_unmapped`): its author amount is zero, the payable waits
    const amount = p.ownerId ? p.authorAmount : p.payable;
    if (p.category === 'B') s.B = s.B.add(amount);
    else s.C = s.C.add(amount);
    sums.set(key, s);
  }
  const table: Record<string, PublishingRow> = {};
  for (const [key, s] of [...sums].sort(([a], [b]) => a.localeCompare(b))) {
    const [ownerId, artistId] = key.split('|') as [string, string];
    table[key] = {
      owner: ownerId ? (ownerName.get(ownerId) ?? ownerId) : '(no owner)',
      pseudonym: artistId ? (artists.get(artistId)?.pseudonym ?? artistId) : '',
      B: s.B.toFixed(12),
      C: s.C.toFixed(12),
    };
  }
  return { total: total.toFixed(12), label: label.toFixed(12), table };
}

/** The sums of a table: B, C and the number of positions. */
export function tableSums(t: PublishingTable) {
  const rows = Object.values(t.table);
  const sum = (k: 'B' | 'C') => rows.reduce((a, r) => a.add(r[k]), new Decimal(0));
  return { B: sum('B'), C: sum('C'), positions: rows.length };
}

/** The keys whose B or C differ between two tables. */
export function tableDiff(before: PublishingTable, after: PublishingTable): string[] {
  const keys = [...new Set([...Object.keys(before.table), ...Object.keys(after.table)])].sort();
  return keys.filter((k) => before.table[k]?.B !== after.table[k]?.B || before.table[k]?.C !== after.table[k]?.C);
}
