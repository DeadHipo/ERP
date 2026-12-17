"""The advertising Main charged before the ERP advertising begins → a csv of `deduction` operations for
`POST /settlements/operations/import?label=0to8` (read-only; writes only --out, git-ignored `data/`: nicknames).

Main, sheet «INCOME  EXPENSE»: per nickname × «Date» month the charged amount «Expense POSTED» (col H, after the
no-recoup flag). Only the Main months up to --last (default 2025-07: its ERP month 2025-06 is the last before the promo
export of the ads module, which starts at 2025-07; ERP month = Main month − 1). One operation per pseudonym × month,
dated the first day of the Main month (the statement that charged it), external id `main-ads:<nick>:<month>`.
The pseudonym is the ERP pseudonym of the nickname (case-insensitive); a nickname with several pseudonyms or none goes
to `unresolved.csv` with its candidates (owner and pseudonym ids) for the operator.

  python3 -I packages/backend/scripts/promo/main_ads_before.py <Main.xlsx> --out <dir> [--last 2025-07]
"""
import csv, datetime, os, sys, collections
from decimal import Decimal as D

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mvp'))
import xl  # noqa: E402
from stores import psql  # noqa: E402


def arg(name, default=None):
    return sys.argv[sys.argv.index('--' + name) + 1] if '--' + name in sys.argv else default


X, OUT, LAST = sys.argv[1], arg('out'), arg('last', '2025-07')
os.makedirs(OUT, exist_ok=True)
num = lambda v: D(str(v)) if isinstance(v, (int, float)) else D(0)
mo = lambda v: (datetime.date(1899, 12, 30) + datetime.timedelta(days=int(v))).strftime('%Y-%m') if isinstance(v, (int, float)) and v > 30000 else None

charged = collections.defaultdict(D); case = {}; rows = collections.defaultdict(list)
for i, r in enumerate(xl.rows(xl.load(X)['INCOME  EXPENSE'])):
    if i == 0: continue
    r = list(r) + [None] * 16
    c = num(r[7]); m = mo(r[2])
    nick = r[3].strip() if isinstance(r[3], str) else ''
    if not c or not m or not nick or m > LAST: continue
    k = nick.lower(); case.setdefault(k, nick)
    charged[(k, m)] += c; rows[(k, m)].append(i + 1)

arts = collections.defaultdict(list)
for aid, p, oid in psql("select id, pseudonym, coalesce(owner_id::text,'') from owners.artists"):
    arts[p.strip().lower()].append((aid, p, oid))

ops, unresolved = [], []
for (k, m), c in sorted(charged.items()):
    if c <= 0: continue
    cands = arts.get(k, [])
    line = {'pseudonym': cands[0][1] if len(cands) == 1 else case[k], 'date': m + '-01', 'amount': f'{c:.2f}', 'kind': 'deduction',
            'external_id': f'main-ads:{case[k]}:{m}', 'comment': f'Реклама по Main за {m} (строки {",".join(map(str, rows[(k, m)]))}), до рекламы ERP с 2025-07'}
    if len(cands) == 1: ops.append(line)
    else: unresolved.append([case[k], m, line['amount'], 'нет псевдонима' if not cands else 'несколько псевдонимов',
                             ' | '.join(f'{a} owner {o or "—"}' for a, _, o in cands)])

cols = ['pseudonym', 'date', 'amount', 'kind', 'external_id', 'comment']
with open(os.path.join(OUT, 'operations_import.csv'), 'w', encoding='utf-8', newline='') as fh:
    w = csv.writer(fh, delimiter=';'); w.writerow(cols); [w.writerow([o[c] for c in cols]) for o in ops]
with open(os.path.join(OUT, 'unresolved.csv'), 'w', encoding='utf-8-sig', newline='') as fh:
    w = csv.writer(fh, delimiter=';'); w.writerow(['Ник Main', 'Месяц Main', 'Сумма', 'Причина', 'Кандидаты']); w.writerows(unresolved)
print('operations', len(ops), sum(D(o['amount']) for o in ops), 'unresolved', len(unresolved), sum(D(u[2]) for u in unresolved),
      'pseudonyms', len({o['pseudonym'] for o in ops}))
