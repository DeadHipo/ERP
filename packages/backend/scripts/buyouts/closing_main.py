"""D-335, read-only, stdlib only: the closing of the buyouts by what Main shows paid.

A payout of Main names a nickname, never a track. So for every seller the payouts of Main (every Expense row except
Advertising and the rows marked IGNORE: royalties, advances, cash «Sample», «Other») are laid over his income of Main
in the order of the report months (FIFO): a report month is paid in the part the payouts reach. The closing of a
seller = Σ over the report months before his buyout of (the part of the month Main shows paid) × (his confirmed money
on the bought ISRCs in that month, by the ERP: `выкуп_по_месяцам.csv` of `closing-by-month.ts`). At the buyout, the
bought tracks are then at 0: what was paid for them leaves with them, what was not paid stays the label's.

    python3 -I packages/backend/scripts/buyouts/closing_main.py <Main.xlsx> <dir with выкуп_по_месяцам.csv and закрытия_по_продавцам.csv>

Writes `<dir>/закрытие_по_main.csv` (per seller) and `<dir>/закрытие_по_main_месяцы.csv` (per seller and month).
"""
import csv, datetime, os, sys
from decimal import Decimal as D
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mvp'))
import xl

main_path, out = sys.argv[1], sys.argv[2]


def month_of(v):
    if isinstance(v, (int, float)) and v:
        d = datetime.date(1899, 12, 30) + datetime.timedelta(days=int(v))
        return '%04d-%02d' % (d.year, d.month)
    if isinstance(v, str) and len(v) >= 10:
        if v[2] == '.':
            return v[6:10] + '-' + v[3:5]
        return v[:7]
    return None


inc = {}    # nick -> {month: D}
pays = {}   # nick -> D
paycat = {}  # nick -> {cat: D}
last_month = None
w = xl.load(main_path)
for rn, r in xl.rows_n(w['INCOME  EXPENSE']):
    if rn == 1:
        continue
    r = list(r) + [None] * 16
    nick, typ, cat, amount, ignore = (r[3] or '').strip(), r[4], r[5] or '', r[6], str(r[14] or '')
    if not nick or not isinstance(amount, (int, float)) or ignore == '1':
        continue
    a = D(str(amount))
    if typ == 'Income':
        m = month_of(r[1]) or month_of(r[2])
        if m is None:
            continue
        inc.setdefault(nick, {})
        inc[nick][m] = inc[nick].get(m, D(0)) + a
        if last_month is None or m > last_month:
            last_month = m
    elif typ == 'Expense' and cat != 'Advertising':
        pays[nick] = pays.get(nick, D(0)) + a
        paycat.setdefault(nick, {})
        paycat[nick][cat] = paycat[nick].get(cat, D(0)) + a

by_lower = {}
for n in set(inc) | set(pays):
    by_lower.setdefault(n.lower(), []).append(n)


def main_nick(p):
    if p in inc or p in pays:
        return p
    c = by_lower.get(p.lower(), [])
    return c[0] if len(c) == 1 else None


def paid_part(nick):
    """month -> the part of the month's Main income the payouts reach (FIFO by report month)."""
    left = pays.get(nick, D(0))
    part = {}
    for m in sorted(inc.get(nick, {})):
        v = inc[nick][m]
        if v <= 0:
            # Main credited nothing for the month: nothing of it was paid (the ERP money of the month is not Main's)
            part[m] = D(0)
            continue
        take = min(max(left, D(0)), v)
        part[m] = take / v
        left -= take
    return part, left


months = list(csv.DictReader(open(os.path.join(out, 'выкуп_по_месяцам.csv'), encoding='utf-8'), delimiter=';'))
sellers = {r['artistId']: r for r in csv.DictReader(open(os.path.join(out, 'закрытия_по_продавцам.csv'), encoding='utf-8'), delimiter=';')}

per = {}
mrows = [['deal', 'договор', 'продавец', 'ник Main', 'месяц', 'B выкупленных (ERP)', 'доход Main за месяц', 'выплачено от месяца', 'в закрытие']]
for r in months:
    sid = r['artistId']
    s = per.setdefault(sid, {'pseudonym': r['продавец'], 'B': D(0), 'close': D(0), 'missing': D(0), 'buyout': r['дата выкупа'], 'doc': r['договор']})
    if r['дата выкупа'] < s['buyout']:
        s['buyout'] = r['дата выкупа']
    b = D(r['B'])
    s['B'] += b
    nick = main_nick(r['продавец'])
    s['nick'] = nick
    if nick is None:
        continue
    part, _ = paid_part(nick)
    m = r['месяц отчёта']
    if m not in part:
        # a month Main has no income for (not in Main yet, e.g. October, or Main counts it elsewhere): not paid by Main
        s['missing'] += b
        f = D(0)
    else:
        f = part[m]
    c = b * f
    s['close'] += c
    mrows.append([r['deal'], r['договор'], r['продавец'], nick, m, '%.2f' % b, '%.2f' % inc.get(nick, {}).get(m, D(0)), '%.4f' % f, '%.2f' % c])

rows = [['продавец', 'ник Main', 'договор', 'дата выкупа', 'B выкупленных до выкупа (ERP)', 'из них в месяцах без дохода в Main',
         'выплачено Main всего', 'из них Royalties / Advance / Sample / Other', 'остаток выплат сверх дохода Main',
         'закрытие по Main', 'позиция сейчас', 'позиция после', 'рекомендация по ISRC']]
tot = D(0)
for sid, s in sorted(per.items(), key=lambda x: -x[1]['close']):
    nick = s.get('nick')
    left = paid_part(nick)[1] if nick else D(0)
    cats = paycat.get(nick, {}) if nick else {}
    close = s['close'].quantize(D('0.01'))
    tot += close
    now = D(sellers.get(sid, {}).get('позиция сейчас', '0') or '0')
    rows.append([s['pseudonym'], nick or 'НЕТ В MAIN', s['doc'], s['buyout'], '%.2f' % s['B'], '%.2f' % s['missing'],
                 '%.2f' % pays.get(nick, D(0)) if nick else '', ' / '.join('%.2f' % cats.get(k, D(0)) for k in ('Royalties', 'Advance', 'Sample', 'Other')),
                 '%.2f' % left, '%.2f' % close, '%.2f' % now, '%.2f' % (now + close), sellers.get(sid, {}).get('рекомендовано', '')])

with open(os.path.join(out, 'закрытие_по_main.csv'), 'w', encoding='utf-8', newline='') as fh:
    csv.writer(fh, delimiter=';').writerows(rows)
with open(os.path.join(out, 'закрытие_по_main_месяцы.csv'), 'w', encoding='utf-8', newline='') as fh:
    csv.writer(fh, delimiter=';').writerows(mrows)
print('last income month in Main:', last_month)
print('closing by Main total: %.2f' % tot)
