"""The no-recoup of advertising in a Main workbook → the no-recoup rules of the ERP (D-340), as a file to apply later.

READ-ONLY on every source; writes only into --out (git-ignored `data/`: nicknames).
  - Main: sheet «INCOME  EXPENSE»: nickname (col D), «Date» (C, the month of the spend in Main), «Expense POSTED» (H,
    what was charged), «ОБНУЛИТЬ ADS расход» (K, the flag), «FIX Expense POSTED (без флажков)» (L, the ad before flags)
  - the ERP allocation `POST /money/ads/query {"grain":"artist,isrc,month"}` saved as json (--erp)
  - the rules in force `GET /ads/recoup-terms` saved as json (--terms), so nothing is set twice
  - owners.artists (psql, SELECT) for the nicknames without ERP ads

The ERP month of an expense = the Main month + --shift (default −1: the video month = the Main spend month − 1, D-310;
the report prints the agreement of the shifts −2…+1 so the choice is visible).

A nickname × Main month is N (gross > 0, nothing charged), R (charged = gross) or P (partly). A pseudonym is
  always   N months only → one 0 % rule per ISRC of its ERP ads, from 1970-01, open (--always-to to close it)
  mixed    N and R months → a 0 % rule per ISRC per range of N months (ERP months; an ERP month without a Main row
           between two N months joins the range), closed at the range end
  never    R months only → nothing
Rules: rules.csv (one line per rule, with the reason), preview_<n>.json (bodies of POST /ads/recoup-terms/preview, ≤ 1000
items), per_nick.csv (Main vs ERP per pseudonym), nick_month.csv (per month), unmatched.csv, summary.md.

  python3 -I packages/backend/scripts/promo/main_norecoup.py <Main.xlsx> --erp <artist_isrc_month.json>
      --terms <recoup-terms.json> --out <dir> [--shift -1] [--always-to YYYY-MM]
"""
import csv, datetime, json, os, sys, collections
from decimal import Decimal as D

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mvp'))
import xl  # noqa: E402
from stores import psql  # noqa: E402


def arg(name, default=None):
    return sys.argv[sys.argv.index('--' + name) + 1] if '--' + name in sys.argv else default


X = sys.argv[1]
OUT = arg('out'); os.makedirs(OUT, exist_ok=True)
SHIFT = int(arg('shift', '-1'))
ALWAYS_TO = arg('always-to')
Z = D(0)


def mshift(m, k):
    y, mo = int(m[:4]), int(m[5:7]) + k
    while mo < 1: y, mo = y - 1, mo + 12
    while mo > 12: y, mo = y + 1, mo - 12
    return f'{y:04d}-{mo:02d}'


def num(v):
    if isinstance(v, (int, float)): return D(str(v))
    try: return D(str(v).strip().replace(',', '.')) if v not in (None, '') else Z
    except Exception: return Z


def month(v):
    return (datetime.date(1899, 12, 30) + datetime.timedelta(days=int(v))).strftime('%Y-%m') if isinstance(v, (int, float)) and v > 30000 else None


def f2(x): return f'{x:.2f}'


def write(name, head, rows):
    with open(os.path.join(OUT, name), 'w', encoding='utf-8-sig', newline='') as fh:
        w = csv.writer(fh, delimiter=';'); w.writerow(head); w.writerows(rows)


# ---- Main ----
main = collections.defaultdict(lambda: {'g': Z, 'c': Z, 'rows': [], 'flags': set()})
nick_case = {}
skipped = []
for i, r in enumerate(xl.rows(xl.load(X)['INCOME  EXPENSE'])):
    if i == 0: continue
    r = list(r) + [None] * 16
    g, c = num(r[11]), num(r[7])
    if not g and not c: continue
    nick = r[3].strip() if isinstance(r[3], str) else ''
    m = month(r[2])
    if not nick or not m: skipped.append((i + 1, nick, m, g, c)); continue
    k = nick.lower(); nick_case.setdefault(k, nick)
    e = main[(k, m)]; e['g'] += g; e['c'] += c; e['rows'].append(i + 1)
    e['flags'].add('' if r[10] is None else str(r[10]).strip())


def state(e):
    if e['g'] <= 0: return None
    if e['c'] == 0: return 'N'
    if e['c'] == e['g']: return 'R'
    return 'P'


# ---- ERP ----
erp_rows = json.load(open(arg('erp')))['rows']
erp = collections.defaultdict(lambda: collections.defaultdict(lambda: collections.defaultdict(D)))  # aid → month → isrc → part
aid_name = {}
for x in erp_rows:
    if not x.get('artistId'): continue
    erp[x['artistId']][x['month']][x['isrc']] += D(x['part']) - D(x.get('bought') or '0')
    aid_name[x['artistId']] = x['pseudonym']
erp_charged = collections.defaultdict(D)
for x in erp_rows:
    if x.get('artistId'): erp_charged[(x['artistId'], x['month'])] += D(x['charged'])

byp = collections.defaultdict(set)
for i, p, mrg in psql("select id, pseudonym, coalesce(merged_into::text,'') from owners.artists"):
    if not mrg: byp[p.strip().lower()].add(i)
for a, p in aid_name.items(): byp[p.strip().lower()].add(a)

terms = json.load(open(arg('terms')))['items']
have = {(t['artistId'], t['isrc']) for t in terms if not t.get('cancelledAt')}

# ---- the shift: which ERP month matches the Main month best (on the months both sides have money) ----
agree = {}
for k in (-2, -1, 0, 1):
    num_ = den = Z
    for (nk, m), e in main.items():
        ids = byp.get(nk, set())
        if len(ids) != 1 or e['g'] <= 0: continue
        a = next(iter(ids)); em = sum(erp[a][mshift(m, k)].values(), Z)
        num_ += min(em, e['g']); den += max(em, e['g'])
    agree[k] = (num_ / den * 100) if den else Z

# ---- per pseudonym ----
nicks = sorted({nk for nk, _ in main}, key=str.lower)
rules, per_nick, nick_month, unmatched = [], [], [], []
cls_count = collections.Counter(); cls_sum = collections.defaultdict(D)
for nk in nicks:
    months = {m: main[(nk, m)] for (n2, m) in main if n2 == nk}
    st = {m: state(e) for m, e in months.items()}
    has_n = any(s == 'N' for s in st.values()); has_r = any(s in ('R', 'P') for s in st.values())
    cls = 'always' if has_n and not has_r else 'mixed' if has_n else 'never'
    g = sum((e['g'] for e in months.values()), Z); c = sum((e['c'] for e in months.values()), Z)
    ids = byp.get(nk, set())
    if len(ids) != 1:
        if has_n or len(ids) > 1:
            unmatched.append([nick_case[nk], cls, 'нет псевдонима' if not ids else f'несколько псевдонимов: {len(ids)}', f2(g), f2(g - c)])
        continue
    a = next(iter(ids))
    # the ERP month of every Main month
    ns = sorted(mshift(m, SHIFT) for m, s in st.items() if s == 'N')
    rs = sorted(mshift(m, SHIFT) for m, s in st.items() if s in ('R', 'P'))
    erp_months = sorted(erp[a])
    ranges = []
    if cls == 'always':
        ranges = [('1970-01', ALWAYS_TO)]
    elif cls == 'mixed':
        # walk the ERP and Main months in order: N opens / extends, R closes; an unknown month joins only between N's
        allm = sorted(set(ns) | set(rs) | set(erp_months))
        cur = None; pending = []
        for m in allm:
            if m in ns:
                if cur is None: cur = [m, m]
                else: cur[1] = m
                pending = []
            elif m in rs:
                if cur: ranges.append(tuple(cur)); cur = None
                pending = []
            else:
                pending.append(m)
        if cur: ranges.append(tuple(cur))
        # Main's latest decision is «not charged»: the last range stays open (the months after Main are not charged)
        if ranges and st[max(m for m, s in st.items() if s)] == 'N':
            ranges[-1] = (ranges[-1][0], None)
    # the ISRCs and the money the rules cover
    covered = Z
    for (fr, to) in ranges:
        isrcs = collections.defaultdict(D)
        for m in erp_months:
            if m >= fr and (to is None or m <= to):
                for i_, v in erp[a][m].items(): isrcs[i_] += v
        for i_, v in sorted(isrcs.items()):
            if v <= 0: continue
            dup = (a, i_) in have
            covered += v
            rules.append({'nick': nick_case[nk], 'artistId': a, 'pseudonym': aid_name.get(a, nick_case[nk]), 'isrc': i_,
                          'from': fr, 'to': to, 'cls': cls, 'erpPart': v, 'dup': dup})
    if has_n or c:
        cls_count[cls] += 1; cls_sum[cls] += g - c
    erp_total = sum((v for m in erp[a] for v in erp[a][m].values()), Z)
    erp_n = sum((v for m in erp[a] for v in erp[a][m].values() if any(m >= fr and (to is None or m <= to) for fr, to in ranges)), Z)
    per_nick.append([nick_case[nk], aid_name.get(a, ''), a, cls, f2(g), f2(c), f2(g - c), f2(erp_total), f2(erp_n), f2(erp_total - erp_n),
                     f2((g - c) - erp_n), ' '.join(f'{fr}..{to or "∞"}' for fr, to in ranges)])
    for m in sorted(set(months) | {mshift(x, -SHIFT) for x in erp_months}):
        e = months.get(m); em = mshift(m, SHIFT)
        ev = sum(erp[a][em].values(), Z) if em in erp[a] else Z
        if not e and not ev: continue
        nick_month.append([nick_case[nk], m, em, st.get(m) or '', ','.join(sorted(e['flags'])) if e else '', f2(e['g']) if e else '', f2(e['c']) if e else '',
                           f2(ev), f2(erp_charged[(a, em)]), f2((e['g'] if e else Z) - ev)])

write('rules.csv', ['Ник Main', 'Псевдоним ERP', 'artistId', 'ISRC', 'С', 'По', 'Класс', 'Доля рекламы ERP в периоде', 'Уже есть правило'],
      [[r['nick'], r['pseudonym'], r['artistId'], r['isrc'], r['from'], r['to'] or '', r['cls'], f2(r['erpPart']), 'да' if r['dup'] else ''] for r in rules])
write('per_nick.csv', ['Ник Main', 'Псевдоним ERP', 'artistId', 'Класс', 'Main реклама', 'Main списано', 'Main не списано', 'ERP доля рекламы (всё)',
                       'ERP попадает под правила', 'ERP останется списанным', 'Main не списано − ERP под правилами', 'Периоды no-recoup (месяцы ERP)'],
      sorted(per_nick, key=lambda r: (r[3] != 'mixed', r[3] != 'always', -float(r[6]))))
write('nick_month.csv', ['Ник Main', 'Месяц Main', 'Месяц ERP', 'Состояние Main', 'Флаг', 'Main реклама', 'Main списано', 'ERP доля', 'ERP списано сейчас',
                         'Main − ERP'], nick_month)
write('unmatched.csv', ['Ник Main', 'Класс', 'Причина', 'Main реклама', 'Main не списано'], unmatched)

new = [r for r in rules if not r['dup']]
items = [{'action': 'set', 'artistId': r['artistId'], 'isrc': r['isrc'], 'recoveryPercent': '0', 'from': r['from'],
          **({'to': r['to']} if r['to'] else {}),
          'comment': f'Main: ноу рекап ({"всегда" if r["cls"] == "always" else "период " + r["from"] + ".." + (r["to"] or "открыт")}), ник {r["nick"]}'} for r in new]
for n in range(0, len(items), 1000):
    json.dump({'items': items[n:n + 1000]}, open(os.path.join(OUT, f'preview_{n // 1000}.json'), 'w'), ensure_ascii=False, indent=1)

with open(os.path.join(OUT, 'summary.md'), 'w', encoding='utf-8') as fh:
    fh.write(f'# Main → правила no-recoup\n\nMain: {X}\nсдвиг месяца ERP = Main {SHIFT:+d}; совпадение сумм по сдвигам: '
             + ', '.join(f'{k:+d}: {v:.1f} %' for k, v in agree.items()) + '\n\n')
    fh.write('| Класс | Псевдонимов | Main не списано |\n|---|---|---|\n')
    for k in ('always', 'mixed', 'never'): fh.write(f'| {k} | {cls_count[k]} | {f2(cls_sum[k])} |\n')
    fh.write(f'\nПравил всего {len(rules)}, новых {len(new)}, уже есть {len(rules) - len(new)}; тел preview {(len(items) + 999) // 1000}.\n')
    fh.write(f'Без псевдонима или неоднозначно: {len(unmatched)}; строк Main без ника или месяца: {len(skipped)}.\n')
print(open(os.path.join(OUT, 'summary.md'), encoding='utf-8').read())
