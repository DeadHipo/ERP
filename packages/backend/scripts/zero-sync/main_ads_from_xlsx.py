"""D-310: the advertising of a Main workbook per row of the sheet INCOME / EXPENSE (read-only, stdlib only), for
`scripts/zero-sync/promo-ads-report.ts --main`: nickname, artistId (the pseudonym of the ERP: the binding of the stage 4
mapping `main_ads_mapping.json` by nickname, else a unique pseudonym of that name), spendMonth = the month of «Date»,
gross = «FIX Expense POSTED (без флажков)», charged = «Expense POSTED» (what FINANCE sums as «Σ Ads (posted)»).

    python3 -I packages/backend/scripts/zero-sync/main_ads_from_xlsx.py <Main.xlsx> <main_ads_mapping.json> <out.json>

The output (personal data: nicknames) goes under the git-ignored `data/`.
"""
import sys, os, json, datetime, collections
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mvp'))
import xl
from stores import psql
from decimal import Decimal as D
X, OLD, OUT = sys.argv[1:4]
nick2a = {}
for x in json.load(open(OLD))['records']:
    if x['artistId']: nick2a.setdefault(x['nickname'].strip().lower(), x['artistId'])
byp = collections.defaultdict(set)
for i, p, m in psql("select id, pseudonym, coalesce(merged_into,'') from owners.artists"):
    if not m: byp[p.strip().lower()].add(i)
num = lambda v: D(str(v)) if isinstance(v, (int, float)) else D(0)
mo = lambda v: (datetime.date(1899, 12, 30) + datetime.timedelta(days=int(v))).strftime('%Y-%m') if isinstance(v, (int, float)) and v > 30000 else None
recs = []; st = collections.Counter(); amt = collections.defaultdict(D)
for i, r in enumerate(xl.rows(xl.load(X)['INCOME  EXPENSE'])):
    if i == 0: continue
    r = list(r) + [None] * 16
    g, c = num(r[11]), num(r[7])
    if not g and not c: continue
    nick = (r[3] or '').strip() if isinstance(r[3], str) else ''
    m = mo(r[2])
    k = nick.lower()
    a = nick2a.get(k) or (next(iter(byp[k])) if len(byp.get(k, ())) == 1 else None)
    s = 'old_map' if k in nick2a else 'pseudonym' if a else 'unmatched'
    st[s] += 1; amt[s] += g
    recs.append({'nickname': nick, 'artistId': a, 'month': m, 'spendMonth': m, 'gross': str(g), 'charged': str(c), 'row': i + 1})
json.dump({'source': X, 'records': recs}, open(OUT, 'w'), ensure_ascii=False, indent=0)
print(len(recs), dict(st), {k: str(v) for k, v in amt.items()}, 'gross', sum(D(x['gross']) for x in recs), 'charged', sum(D(x['charged']) for x in recs))
