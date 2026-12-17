"""Spread promo rows of zero-erp over the pseudonyms of the ERP split, the way the ERP charges advertising (D-155, D-330).

READ-ONLY on every source:
  - promo rows: the screen's own export (csv of «Promo expenses», any filter; columns `ID`, `Rate`, `Promo date`,
    `Duplicate`, `Spotify ISRC (formatted)` / `ISRC`, `Label`) or the rows.csv of `artist_promo.py` (`id`, `rate`,
    `promo_date`, `duplicate`, `ISRC (куда)`, `Тенант`)
  - `--map <rows.csv of artist_promo.py>`: the ISRC of a row found by title there, for rows without an ISRC
  - ERP PostgreSQL (psql in the container, SELECT only): splits.*, owners.artists, owners.owners, buyouts.items

The rule (the same as `facade/ads.ts`, approximated here for reading): the split in force on the first day of the promo
month (`valid_to` exclusive); the rows that bear are the non-zero, non-MC rows whose owner is not a label; the rate is
divided by their percents (shares of the bearing rows, so Σ parts = rate). Not applied: the recovery percent (100 % here)
and the buyout of a seller (an ISRC with an acting buyout item is marked `buyout` instead). A row without a split at its
month, or without an ISRC, stays «не раскидано» with its reason.

Writes into --out (default: beside the input, folder `split_<input name>`): by_pseudonym_month.csv (pseudonym × promo
month), by_isrc_pseudonym.csv (ISRC × pseudonym: share, part), rows_split.csv (every row × bearing pseudonym),
not_split.csv, summary.txt. CSV is `;`, UTF-8 with BOM. Duplicates (`Duplicate` = true) are left out of every sum.

  python3 -I packages/backend/scripts/promo/promo_split.py <export.csv | rows.csv> [--map <rows.csv>] [--focus Raiden] [--out <dir>]
"""
import csv, os, re, sys
from collections import defaultdict
from decimal import Decimal

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mvp'))
from stores import ROOT, psql  # noqa: E402

Q = Decimal('0.01')


def arg(name, default=None):
    return sys.argv[sys.argv.index('--' + name) + 1] if '--' + name in sys.argv else default


def norm_isrc(v):
    v = re.sub(r'[^A-Za-z0-9]', '', str(v or '')).upper()
    return v if re.fullmatch(r'[A-Z]{2}[A-Z0-9]{3}[0-9]{7}', v) else ''


def month_of(v):
    v = str(v or '').strip()
    m = re.match(r'(\d{1,2}) / (\d{1,2}) / (\d{4})', v)
    if m:
        return '%s-%02d' % (m.group(3), int(m.group(2)))
    return v[:7]


def sq(v):
    return "'" + str(v).replace("'", "''") + "'"


def pc(v):
    t = format(Decimal(v), 'f')
    return t.rstrip('0').rstrip('.') if '.' in t else t


def read_rows(path):
    with open(os.path.expanduser(path), encoding='utf-8-sig', newline='') as f:
        sample = f.readline()
        f.seek(0)
        rd = csv.DictReader(f, delimiter=';' if sample.count(';') > sample.count(',') else ',')
        out = []
        for r in rd:
            if 'ID' in r:  # the screen's export
                out.append({'id': r['ID'], 'rate': r['Rate'], 'month': month_of(r['Promo date']),
                            'dup': str(r.get('Duplicate')).lower() == 'true',
                            'isrc': norm_isrc(r.get('Spotify ISRC (formatted)')) or norm_isrc(r.get('ISRC')),
                            'label': r.get('Label') or '', 'title': r.get('Track title (canonical)') or r.get('Track (raw)') or ''})
            else:  # rows.csv of artist_promo.py
                out.append({'id': r['id'], 'rate': r['rate'], 'month': month_of(r['promo_date']),
                            'dup': str(r.get('duplicate')).lower() == 'true', 'isrc': norm_isrc(r.get('ISRC (куда)')),
                            'label': r.get('Тенант') or r.get('label') or '', 'title': r.get('track_title_canonical') or ''})
        return out


def main():
    if len(sys.argv) < 2 or sys.argv[1].startswith('--'):
        raise SystemExit(__doc__)
    src = sys.argv[1]
    rows = read_rows(src)
    if arg('map'):
        found = {r['id']: r['isrc'] for r in read_rows(arg('map'))}
        for r in rows:
            if not r['isrc'] and found.get(r['id']):
                r['isrc'], r['by_map'] = found[r['id']], True
    focus = arg('focus')
    base = os.path.splitext(os.path.basename(src))[0]
    out = arg('out') or os.path.join(os.path.dirname(os.path.abspath(os.path.expanduser(src))), 'split_' + re.sub(r'\W+', '_', base))
    os.makedirs(out, exist_ok=True)

    isrcs = sorted({r['isrc'] for r in rows if r['isrc']})
    names, label_owner = {}, {}
    for aid, ps, kind in psql("select a.id, a.pseudonym, coalesce(o.kind,'') from owners.artists a left join owners.owners o on o.id = a.owner_id"):
        names[aid], label_owner[aid] = ps, kind == 'label'
    splits = defaultdict(list)  # isrc -> [(from, to, [(artist, percent, mc)])]
    bought = set()
    if isrcs:
        lst = ','.join(sq(i) for i in isrcs)
        by_id = {}
        for sid, isrc, vf, vt in psql("select id, isrc, valid_from, coalesce(valid_to::text,'') from splits.splits where isrc in (%s)" % lst):
            by_id[sid] = (isrc, vf, vt, [])
        for sid, aid, pct, mc in psql("""select ss.split_id, ss.artist_id, ss.percent, ss.is_mc from splits.split_shares ss
                                        join splits.splits sp on sp.id = ss.split_id where sp.isrc in (%s)""" % lst):
            by_id[sid][3].append((aid, Decimal(pct), mc == 't'))
        for isrc, vf, vt, shares in by_id.values():
            splits[isrc].append((vf, vt, shares))
        bought = {i for (i,) in psql("select distinct isrc from buyouts.items where cancelled_at is null and isrc in (%s)" % lst)}

    def split_at(isrc, month):
        d = month + '-01'
        for vf, vt, shares in splits.get(isrc, []):
            if vf <= d and (not vt or d < vt):
                return shares
        return None

    parts, not_split = [], []
    for r in rows:
        if r['dup']:
            continue
        rate = Decimal(str(r['rate'] or '0'))
        if not r['isrc']:
            not_split.append((r, 'нет ISRC'))
            continue
        sh = split_at(r['isrc'], r['month'])
        if sh is None:
            not_split.append((r, 'нет сплита на %s' % r['month'] if r['isrc'] in splits else 'ISRC нет в сплитах ERP'))
            continue
        bear = [(a, p) for a, p, mc in sh if p and not mc and not label_owner.get(a)]
        if not bear:
            not_split.append((r, 'в сплите нет строк артистов (лейбл / MC)'))
            continue
        total = sum(p for _, p in bear)
        amounts = [(rate * p / total).quantize(Q) for _, p in bear]
        # the residue to the largest share, so Σ parts = rate exactly
        i = max(range(len(bear)), key=lambda k: bear[k][1])
        amounts[i] += rate - sum(amounts)
        for (a, p), amt in zip(bear, amounts):
            parts.append((r, a, p, total, amt))

    def write(name, head, body):
        with open(os.path.join(out, name), 'w', encoding='utf-8-sig', newline='') as f:
            w = csv.writer(f, delimiter=';')
            w.writerow(head)
            w.writerows(body)

    months = sorted({r['month'] for r, *_ in parts} | {r['month'] for r, _ in not_split})
    pm = defaultdict(Decimal)
    for r, a, p, t, amt in parts:
        pm[(names.get(a, a), r['month'])] += amt
    people = sorted({k[0] for k in pm}, key=lambda n: -sum(v for k, v in pm.items() if k[0] == n))
    ns = defaultdict(Decimal)
    for r, why in not_split:
        ns[r['month']] += Decimal(str(r['rate'] or '0'))
    write('by_pseudonym_month.csv', ['Псевдоним'] + months + ['Итого'],
          [[n] + [pm.get((n, m), '') for m in months] + [sum(v for k, v in pm.items() if k[0] == n)] for n in people]
          + [['(не раскидано)'] + [ns.get(m, '') for m in months] + [sum(ns.values())]]
          + [['ИТОГО'] + [sum(v for k, v in pm.items() if k[1] == m) + ns.get(m, 0) for m in months]
             + [sum(pm.values()) + sum(ns.values())]])
    ip = defaultdict(lambda: [Decimal(0), set(), Decimal(0), set()])
    for r, a, p, t, amt in parts:
        x = ip[(r['isrc'], names.get(a, a))]
        x[0] += amt
        x[1].add('%s%% из %s%%' % (pc(p), pc(t)))
        x[3].add(r['title'])
    write('by_isrc_pseudonym.csv', ['ISRC', 'Название', 'Псевдоним', 'Доля в сплите (из суммы несущих строк)', 'Часть, $', 'Выкуп'],
          [[k[0], ' | '.join(sorted(v[3]))[:120], k[1], ', '.join(sorted(v[1])), v[0], 'buyout' if k[0] in bought else '']
           for k, v in sorted(ip.items(), key=lambda kv: (kv[0][0], -kv[1][0]))])
    write('rows_split.csv', ['id', 'Месяц', 'ISRC', 'Название', 'Лейбл/тенант', 'Ставка', 'Псевдоним', 'Доля', 'Из', 'Часть', 'ISRC по названию'],
          [[r['id'], r['month'], r['isrc'], r['title'], r['label'], r['rate'], names.get(a, a), pc(p), pc(t), amt,
            'да' if r.get('by_map') else ''] for r, a, p, t, amt in parts])
    write('not_split.csv', ['id', 'Месяц', 'ISRC', 'Название', 'Лейбл/тенант', 'Ставка', 'Причина'],
          [[r['id'], r['month'], r['isrc'], r['title'], r['label'], r['rate'], why] for r, why in not_split])

    total_rate = sum(Decimal(str(r['rate'] or '0')) for r in rows if not r['dup'])
    lines = ['Источник: %s, строк %d (дублей %d, не считаются)' % (src, len(rows), sum(1 for r in rows if r['dup'])),
             'Сумма без дублей: %s; раскидано: %s; не раскидано: %s' % (total_rate, sum(a for *_, a in parts), sum(ns.values()))]
    if focus:
        fm = {m: pm.get((focus, m), Decimal(0)) for m in months}
        lines.append('%s: %s  (%s)' % (focus, sum(fm.values()), ', '.join('%s %s' % kv for kv in fm.items() if kv[1])))
    lines += ['  %-24s %10s' % (n, sum(v for k, v in pm.items() if k[0] == n)) for n in people[:15]]
    lines.append('Файлы: ' + out)
    open(os.path.join(out, 'summary.txt'), 'w', encoding='utf-8').write('\n'.join(lines) + '\n')
    print('\n'.join(lines))


main()
