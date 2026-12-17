"""The promo expenses of zero-erp for ONE pseudonym: which promo row goes to which ISRC of the pseudonym, and how sure.

READ-ONLY on every source:
  - the owner's download of the screen «Promo expenses» (`zero-sync/fetch-promo.ts`, json with `rows`)
  - ERP PostgreSQL (psql in the container, SELECT only, see `../mvp/stores.py`): owners.artists, owners.track_meta,
    owners.tracks, owners.track_labels, labels.labels, splits.*, buyouts.items

The catalog of the pseudonym = every ISRC where it is a split row or a participation (any version of the split) plus
every ISRC whose catalog meta (`track_meta.artists`) names it. A promo row is matched in this order:
  isrc               the ISRC of the promo row is in the catalog (whatever artist name the row carries)
  title              the row names the pseudonym (or names no artist at all: `_no_artist`), its ISRC is not in the
                     catalog or missing, its title matches exactly one catalog title; `_isrc_foreign` = the row had
                     an ISRC outside the catalog (a wrong Spotify recognition, the title wins)
  title_ambiguous    … matches several catalog ISRCs (one title in several releases): the candidate with the most
                     promo money by ISRC is taken, all are listed
  isrc_foreign       the row names the pseudonym, its ISRC is not in the catalog and the title matches nothing
                     (a feat the ERP split lacks, or a wrong recognition)
  unmatched          the row names the pseudonym, no ISRC, no title
  title_sound_author the row names no Spotify artist, its raw artist is the author of a TikTok sound (a nickname),
                     no ISRC, and its canonical title is exactly a catalog title
  review.csv         the row names ANOTHER artist and has no catalog ISRC, but its title equals a catalog title:
                     listed for review only, never summed into an ISRC

Writes into --out (default data/promo/<pseudonym>/<date of the download>/, git-ignored: the rows hold bloggers'
profiles): isrc_summary.csv, by_month.csv, rows.csv, review.csv, catalog_without_promo.csv, summary.txt.
CSV is `;`-separated UTF-8 with BOM (opens in Excel as is). Money is the `rate` of the row as text, summed exactly.

  python3 -I packages/backend/scripts/promo/artist_promo.py <promo-expenses-all.json> --artist Raiden
      [--tenant-ids <marketing-promo-expenses.csv>] [--out <dir>]
"""
import csv, json, os, re, sys, unicodedata
from collections import defaultdict
from decimal import Decimal

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mvp'))
from stores import ROOT, psql  # noqa: E402


def arg(name, default=None):
    return sys.argv[sys.argv.index('--' + name) + 1] if '--' + name in sys.argv else default


def norm_isrc(v):
    v = re.sub(r'[^A-Za-z0-9]', '', str(v or '')).upper()
    return v if re.fullmatch(r'[A-Z]{2}[A-Z0-9]{3}[0-9]{7}', v) else ''


def norm_title(v):
    """Lower case, no accents, brackets and « - » as plain separators: «X (Super Slowed)» == «X - Super Slowed»."""
    v = unicodedata.normalize('NFKD', str(v or '')).encode('ascii', 'ignore').decode().lower()
    v = re.sub(r'[^a-z0-9]+', ' ', v)
    return ' '.join(v.split())


def pc(v):
    """A percent or points as plain text: 50.000000 -> 50, 16.600000 -> 16.6."""
    t = format(Decimal(v), 'f')
    return t.rstrip('0').rstrip('.') if '.' in t else t


def sq(v):
    return "'" + str(v).replace("'", "''") + "'"


def main():
    if len(sys.argv) < 2 or sys.argv[1].startswith('--') or not arg('artist'):
        raise SystemExit(__doc__)
    src, pseudonym = sys.argv[1], arg('artist')
    data = json.load(open(src, encoding='utf-8'))
    rows = data['rows'] if isinstance(data, dict) else data
    fetched = (data.get('fetchedAt') or '')[:10] if isinstance(data, dict) else ''
    out = arg('out') or os.path.join(ROOT, 'data', 'promo', pseudonym, fetched or 'download')
    os.makedirs(out, exist_ok=True)

    # the tenant of a row: zero-erp reads `tenant_slug`, else `label` («-» / empty = 0to8), and the grid gives no
    # `tenant_slug`. With --tenant-ids (the screen's own export under 0to8, column `ID` first, D-308) a «-» row listed
    # there is 0to8, one not listed is Echo8, one newer than the export (id above its largest) is unknown.
    ids_file = arg('tenant-ids')
    ids0 = set()
    if ids_file:
        with open(os.path.expanduser(ids_file), encoding='utf-8-sig', newline='') as f:
            rd = csv.reader(f)
            next(rd)
            ids0 = {row[0].strip() for row in rd if row and row[0].strip().isdigit()}
    max0 = max((int(i) for i in ids0), default=0)

    def tenant(r):
        lab = str(r.get('label') or '').strip()
        if lab not in ('', '-'):
            return lab
        if not ids0:
            return '0to8 («-», по умолчанию)'
        rid = str(r.get('id') or '')
        if rid in ids0:
            return '0to8 («-», по экспорту)'
        return 'Echo8 («-», нет в экспорте 0to8)' if rid.isdigit() and int(rid) <= max0 else '? («-», новее экспорта)'

    # --- the pseudonym in the ERP
    found = psql("select id, pseudonym from owners.artists where merged_into is null and pseudonym_norm = lower(%s)"
                 % sq(pseudonym))
    if len(found) != 1:
        raise SystemExit('pseudonym %r: %d rows in owners.artists %s' % (pseudonym, len(found), found))
    aid = found[0][0]
    name_re = re.compile(r'(?<![a-z0-9])' + re.escape(norm_title(pseudonym)) + r'(?![a-z0-9])')

    labels = dict(psql('select id, name from labels.labels'))
    names = dict(psql('select id, pseudonym from owners.artists'))
    cat = defaultdict(lambda: {'src': set(), 'title': '', 'version': '', 'meta_artists': '', 'share': '', 'split_from': '',
                               'others': '', 'part': '', 'label': '', 'buyout': ''})
    # split rows: the version in force today, else the latest one
    for isrc, vf, vt, pct, others in psql("""
        select sp.isrc, sp.valid_from, coalesce(sp.valid_to::text,''), ss.percent,
               (select string_agg(o.artist_id || '=' || o.percent, ',') from splits.split_shares o
                 where o.split_id = sp.id and o.artist_id <> ss.artist_id)
          from splits.splits sp join splits.split_shares ss on ss.split_id = sp.id
         where ss.artist_id = %s order by sp.isrc, sp.valid_from""" % sq(aid)):
        c = cat[isrc]
        c['src'].add('split')
        c['share'], c['split_from'] = ('%s%%' % pc(pct)) + ('' if not vt else ' (до %s)' % vt), vf
        c['others'] = ', '.join('%s %s%%' % (names.get(o.split('=')[0], o.split('=')[0]), pc(o.split('=')[1]))
                                for o in (others or '').split(',') if o)
    for isrc, pct, base, frm, vt in psql("""select isrc, percent, base, coalesce(from_artist_id,''), coalesce(valid_to::text,'')
          from splits.participations where artist_id = %s""" % sq(aid)):
        c = cat[isrc]
        c['src'].add('participation')
        c['part'] = '%s%% of %s%s%s' % (pc(pct), base, (' from ' + names.get(frm, frm)) if frm else '',
                                         (' до ' + vt) if vt else '')
    for (isrc,) in psql("select isrc from owners.track_meta where artists ilike %s" % sq('%' + pseudonym + '%')):
        cat[isrc]['src'].add('meta')
    isrcs = ','.join(sq(i) for i in cat)
    if isrcs:
        for isrc, title, version, artists in psql(
                "select isrc, coalesce(title,''), coalesce(version,''), coalesce(artists,'') from owners.track_meta where isrc in (%s)" % isrcs):
            cat[isrc].update(title=title, version=version, meta_artists=artists)
        for isrc, title in psql("select isrc, min(title) from owners.tracks where isrc in (%s) group by isrc" % isrcs):
            if not cat[isrc]['title']:
                cat[isrc]['title'] = title
        for isrc, lid in psql("""select distinct on (isrc) isrc, label_id from owners.track_labels where isrc in (%s)
                                 order by isrc, valid_from desc""" % isrcs):
            cat[isrc]['label'] = labels.get(lid, lid)
        for isrc, pts, bd in psql("""select isrc, bought_points, buyout_date from buyouts.items
                                     where artist_id = %s and cancelled_at is null and isrc in (%s)""" % (sq(aid), isrcs)):
            cat[isrc]['buyout'] = '%s pt с %s' % (pc(pts), bd)

    by_title = defaultdict(list)
    for isrc, c in cat.items():
        if c['title']:
            by_title[norm_title(c['title'])].append(isrc)

    # --- the promo rows
    detail, review, pending = [], [], []
    for r in rows:
        isrc = norm_isrc(r.get('spotify_isrc_formatted')) or norm_isrc(r.get('spotify_isrc'))
        names_row = norm_title(r.get('raw_artist_name')) + ' | ' + norm_title(r.get('spotify_artist_name'))
        named = bool(name_re.search(names_row))
        titles = [norm_title(r.get(k)) for k in ('track_title_canonical', 'spotify_track_title', 'raw_track_title')]
        hit = next((by_title[t] for t in titles if t and t in by_title), None)
        no_artist = names_row == ' | '
        # «Artist (raw)» is the author of a TikTok sound (a blogger's nickname), Spotify found nothing, no ISRC, and the
        # canonical title is exactly a catalog title: the pseudonym's track under an uploader's name
        sound_author = (not norm_title(r.get('spotify_artist_name')) and not isrc and bool(titles[0])
                        and titles[0] in by_title)
        if isrc and isrc in cat:
            detail.append((r, isrc, 'isrc', isrc, ''))
        elif (named or no_artist) and hit:
            pending.append((r, isrc, 'named' if named else 'no_artist', hit))
        elif sound_author:
            pending.append((r, isrc, 'sound_author', by_title[titles[0]]))
        elif named and isrc:
            detail.append((r, isrc, 'isrc_foreign', isrc, ''))
        elif named:
            detail.append((r, isrc, 'unmatched', '', ''))
        elif hit:
            review.append((r, isrc, ' '.join(sorted(hit))))

    # a title of several catalog ISRCs goes to the one with the most promo money by ISRC (the promoted version)
    by_isrc_money = defaultdict(Decimal)
    for r, _, _, t, _ in detail:
        by_isrc_money[t] += Decimal(str(r.get('rate') or '0'))
    for r, isrc, how, hit in pending:
        target = sorted(hit, key=lambda i: (-by_isrc_money[i], i))[0]
        method = 'title' if len(hit) == 1 else 'title_ambiguous'
        if how != 'named':
            method += '_' + how
        elif isrc:
            method += '_isrc_foreign'
        detail.append((r, isrc, method, target, ' '.join(sorted(hit)) if len(hit) > 1 else ''))

    # --- summaries
    def money(v):
        return Decimal(str(v or '0'))

    agg = defaultdict(lambda: {'n': 0, 'sum': Decimal(0), 'nodup': Decimal(0), 'dup_n': 0, 'first': '', 'last': '',
                               'methods': defaultdict(int), 'cur': set(), 'month': defaultdict(Decimal)})
    for r, isrc, method, target, cands in detail:
        a = agg[target or '(не найден)']
        a['n'] += 1
        a['sum'] += money(r.get('rate'))
        dup = str(r.get('duplicate')).lower() == 'true'
        if dup:
            a['dup_n'] += 1
        else:
            a['nodup'] += money(r.get('rate'))
            a['month'][(r.get('promo_date') or '')[:7]] += money(r.get('rate'))
        d = (r.get('promo_date') or '')[:10]
        a['first'] = min(a['first'] or d, d)
        a['last'] = max(a['last'] or d, d)
        a['methods'][method] += 1
        a['cur'].add(r.get('currency') or '')

    def write(name, head, body):
        with open(os.path.join(out, name), 'w', encoding='utf-8-sig', newline='') as f:
            w = csv.writer(f, delimiter=';')
            w.writerow(head)
            w.writerows(body)

    def info(isrc):
        c = cat.get(isrc)
        if c is None:
            return ['', '', '', '', '', '', '', '', 'нет в ERP у ' + pseudonym]
        return [c['title'], c['label'], c['share'], c['split_from'], c['others'], c['part'], c['buyout'], c['meta_artists'],
                '+'.join(sorted(c['src']))]

    order = sorted(agg, key=lambda k: -agg[k]['nodup'])
    write('isrc_summary.csv',
          ['ISRC', 'Название (каталог)', 'Лейбл', 'Доля ' + pseudonym, 'Сплит с', 'Другие в сплите', 'Участие', 'Выкуп',
           'Артисты (мета)', 'Откуда в каталоге', 'Промо, шт', 'Из них дубли', 'Сумма без дублей', 'Сумма с дублями',
           'Валюта', 'Первое', 'Последнее', 'Как найдено', 'Названия в промо'],
          [[k] + info(k) + [agg[k]['n'], agg[k]['dup_n'], agg[k]['nodup'], agg[k]['sum'], ','.join(sorted(agg[k]['cur'])),
                            agg[k]['first'], agg[k]['last'],
                            ', '.join('%s %d' % kv for kv in sorted(agg[k]['methods'].items())),
                            ' | '.join(sorted({str(r.get('track_title_canonical') or r.get('raw_track_title') or '')
                                               for r, _, _, t, _ in detail if (t or '(не найден)') == k}))]
           for k in order])
    months = sorted({m for a in agg.values() for m in a['month']})
    write('by_month.csv', ['ISRC', 'Название'] + months + ['Итого без дублей'],
          [[k, (cat[k]['title'] if k in cat else '')] + [agg[k]['month'].get(m, '') for m in months] + [agg[k]['nodup']]
           for k in order])
    cols = ['id', 'promo_date', 'rate', 'currency', 'duplicate', 'unavailable', 'promo_platform', 'profile_name', 'promo_link',
            'raw_track_title', 'raw_artist_name', 'spotify_track_title', 'spotify_artist_name', 'track_title_canonical', 'label']
    write('rows.csv', ['Тенант', 'Как найдено', 'ISRC (куда)', 'Название (каталог)', 'Лейбл трека в ERP', 'ISRC в промо',
                       'Кандидаты'] + cols,
          [[tenant(r), m, t, (cat[t]['title'] if t in cat else ''), (cat[t]['label'] if t in cat else ''), i, c]
           + [r.get(k, '') for k in cols]
           for r, i, m, t, c in sorted(detail, key=lambda x: (x[3], x[0].get('promo_date') or ''))])
    write('review.csv', ['Кандидаты (ISRC каталога по названию)', 'ISRC в промо'] + cols,
          [[c, i] + [r.get(k, '') for k in cols] for r, i, c in review])
    write('catalog_without_promo.csv', ['ISRC', 'Название (каталог)', 'Лейбл', 'Доля', 'Сплит с', 'Другие в сплите', 'Участие',
                                        'Выкуп', 'Артисты (мета)', 'Откуда в каталоге'],
          [[k] + info(k) for k in sorted(cat, key=lambda k: cat[k]['title']) if k not in agg])

    by_m = defaultdict(lambda: [0, Decimal(0)])
    for r, _, m, _, _ in detail:
        if str(r.get('duplicate')).lower() != 'true':
            by_m[m][0] += 1
            by_m[m][1] += money(r.get('rate'))
    # how a row was matched × promo month (no duplicates): what is sure and what is a guess, per month
    mm = defaultdict(Decimal)
    for r, _, m, _, _ in detail:
        if str(r.get('duplicate')).lower() != 'true':
            mm[(m, (r.get('promo_date') or '')[:7])] += money(r.get('rate'))
    all_months = sorted({k[1] for k in mm})
    write('by_method_month.csv', ['Как найдено'] + all_months + ['Итого'],
          [[m] + [mm.get((m, mo), '') for mo in all_months] + [sum(v for k, v in mm.items() if k[0] == m)]
           for m in sorted(by_m)]
          + [['ИТОГО'] + [sum(v for k, v in mm.items() if k[1] == mo) for mo in all_months] + [sum(mm.values())]])
    # tenant × sure/guess × promo month (no duplicates)
    tm = defaultdict(Decimal)
    for r, _, m, _, _ in detail:
        if str(r.get('duplicate')).lower() != 'true':
            tm[(tenant(r), 'по ISRC' if m == 'isrc' else 'по названию и прочее', (r.get('promo_date') or '')[:7])] += money(r.get('rate'))
    tkeys = sorted({k[:2] for k in tm})
    body = []
    for t in sorted({k[0] for k in tkeys}):
        body += [[t, w] + [tm.get((t, w, mo), '') for mo in all_months] + [sum(v for k, v in tm.items() if k[:2] == (t, w))]
                 for tt, w in tkeys if tt == t]
        body.append([t, 'итого'] + [sum(v for k, v in tm.items() if k[0] == t and k[2] == mo) or '' for mo in all_months]
                    + [sum(v for k, v in tm.items() if k[0] == t)])
    body.append(['ИТОГО', ''] + [sum(v for k, v in tm.items() if k[2] == mo) for mo in all_months] + [sum(tm.values())])
    write('by_tenant_month.csv', ['Тенант', 'Как найдено'] + all_months + ['Итого'], body)
    lines = ['Источник: %s (снято %s, строк %d)' % (os.path.relpath(src, ROOT), data.get('fetchedAt', '?'), len(rows)),
             'Псевдоним: %s (%s); ISRC в каталоге ERP: %d (сплит/участие %d, мета %d)' % (
                 pseudonym, aid, len(cat), sum(1 for c in cat.values() if c['src'] & {'split', 'participation'}),
                 sum(1 for c in cat.values() if 'meta' in c['src'])),
             'Промо-строк найдено: %d, валюты: %s' % (len(detail), ', '.join(sorted({r.get('currency') or '' for r, *_ in detail}))),
             'Без дублей по способу:']
    lines += ['  %-28s %5d  %12s' % (m, v[0], v[1]) for m, v in sorted(by_m.items())]
    lines += ['  %-28s %5d  %12s' % ('ИТОГО', sum(v[0] for v in by_m.values()), sum(v[1] for v in by_m.values())),
              'ISRC с промо: %d (из них не у %s в ERP: %d); ISRC каталога без промо: %d' % (
                  len([k for k in agg if k != '(не найден)']), pseudonym,
                  len([k for k in agg if k != '(не найден)' and k not in cat]), len([k for k in cat if k not in agg])),
              'На проверку (название как у трека %s, артист другой): %d строк, %s' % (
                  pseudonym, len(review), sum(money(r.get('rate')) for r, *_ in review)),
              'Файлы: ' + os.path.relpath(out, ROOT)]
    open(os.path.join(out, 'summary.txt'), 'w', encoding='utf-8').write('\n'.join(lines) + '\n')
    print('\n'.join(lines))


main()
