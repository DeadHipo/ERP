"""The promo of zero-erp as advertising expenses of the ERP: ISRC; month; amount; comment, one file per month and payer.

READ-ONLY on every source:
  - `ролики_все.csv` of `promo_vs_main.py` (every counted video: id, month, tenant, ISRC and how it was found)
  - the promo download itself (json with `rows`): profile and sound of a video, for the fallbacks
  - ClickHouse (SELECT): the last Believe book (label of the file) and the title of an ISRC; PostgreSQL (SELECT): the files'
    labels, the ERP tracks
  - `--zero-heads`: the ISRCs of zero-erp 0to8 (a new release not yet in Believe is 0to8)
  - `--isrc-map <csv>` (optional): id;ISRC-кандидат;Класс of an agent's search, class «A…» only

A video without an ISRC after the matcher gets one, in this order (each marked, confidence «низкая»):
  same_title   other videos of the same title without the version words carry ISRCs: the one with the most money
               (never for «original sound» titles)
  agent        the agent's map
  profile      the videos of the same profile in the same month with an ISRC: the one with ≥ 70 % of their money
Payer: the tenant of the video (0to8 / Echo8); a tenant unknown («0to8?», newer than the screen's export) → the book of
the ISRC's last Believe file, else 0to8 for a zero-erp 0to8 ISRC, else 0to8 (marked).

  python3 -I packages/backend/scripts/promo/ads_export.py <ролики_все.csv> <promo.json> --zero-heads <heads.json>
      [--isrc-map <csv>] --out data/promo/ads-export/<date>
"""
import csv, collections, json, os, re, sys, unicodedata
from decimal import Decimal as D

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mvp'))
from stores import ch, psql  # noqa: E402


def arg(name, default=None):
    return sys.argv[sys.argv.index('--' + name) + 1] if '--' + name in sys.argv else default


def nt(s):
    s = unicodedata.normalize('NFKD', s or '')
    s = ''.join(c for c in s if not unicodedata.combining(c)).lower()
    return ' '.join(re.sub(r'[^0-9a-zа-яё]+', ' ', s).split())


VER_RE = re.compile(r'\b(super slowed|ultra slowed|mega slowed|over slowed|slowed reverb|slowed|super sped up|ultra sped up|sped up|'
                    r'speed up|extended|instrumental|reverb|nightcore|tiktok version|version|remix|alt|vocal)\b')
ORIGINAL = re.compile(r'(original sound|original audio|som original|sonido original|son original|suara asli|оригинальн\w* звук|'
                      r'originalton|suono originale|orijinal ses|nhac nen|เสียงต้นฉบับ|الصوت الأصلي|오리지널 사운드|オリジナル|原声|原聲|'
                      r'audio original|оригинал)', re.I)


def is_original(t):
    return bool(ORIGINAL.search(t or '')) or bool(ORIGINAL.search(nt(t)))


def base_title(t):
    return ' '.join(VER_RE.sub(' ', nt(t)).split())


HIGH = ('isrc', 'music_id')       # the video's own ISRC, or the ISRC of the same TikTok sound
MID = ('title_exact', 'isrc_bad→title_exact', 'title_found_no_split')
HOW = {
    'isrc': 'ISRC ролика', 'music_id': 'ISRC того же звука TikTok', 'title_exact': 'название + артист',
    'title_found': 'название + артист', 'title_no_artist_check': 'название без проверки артиста',
    'title_ambiguous→top': 'название, несколько ISRC → с наибольшим промо', 'fuzzy': 'похожее название (нечётко)',
    'same_title': 'ISRC других роликов того же названия', 'agent': 'найден агентом по каталогу',
    'profile': 'ISRC других роликов того же профиля в месяце', 'original_sound→artist': 'original sound артиста, трек неизвестен',
    'not_found': 'название не найдено в каталоге', 'no_title': 'нет названия',
}


def how_group(m):
    if m in ('same_title', 'agent', 'profile'):
        return m
    m2 = re.sub(r'_(no_split|no_artist)$', '', m.replace('isrc_bad→', ''))
    if m2.startswith('fuzzy'):
        return 'fuzzy'
    if 'ambiguous' in m2:
        return 'title_ambiguous→top'
    return m2


def confidence(m):
    g = how_group(m)
    if g in HIGH and not m.startswith('isrc_bad'):
        return 'высокая'
    if m in MID or g == 'title_exact':
        return 'средняя'
    return 'низкая'


def main():
    if len(sys.argv) < 3 or not arg('out') or not arg('zero-heads'):
        raise SystemExit(__doc__)
    out = arg('out')
    os.makedirs(os.path.join(out, 'по месяцам'), exist_ok=True)
    with open(sys.argv[1], encoding='utf-8-sig', newline='') as f:
        rows = list(csv.DictReader(f, delimiter=';'))
    dump = {str(r.get('id')): r for r in json.load(open(sys.argv[2], encoding='utf-8'))['rows']}

    # ---- the book of an ISRC: the label of its last Believe file
    flabel = dict(psql("select f.id::text, l.name from public.source_files f join labels.labels l on l.id = f.label_id"))
    book, btitle = {}, {}
    for r in ch("SELECT isrc, toString(argMax(file_id, sales_month)) AS f, argMax(track_title, sales_month) AS t, "
                "argMax(artist_name, sales_month) AS a FROM rows WHERE isrc != '' GROUP BY isrc FORMAT JSONEachRow"):
        book[r['isrc']] = flabel.get(r['f'], '')
        btitle[r['isrc']] = (r['t'], r['a'])
    zero0 = {}
    for r in json.load(open(os.path.expanduser(arg('zero-heads')), encoding='utf-8'))['rows']:
        zero0[r['trackIsrc']] = r.get('trackTitle') or ''
    erp = {i: t for i, t in psql("select t.isrc, coalesce(m.title, t.title, '') from owners.tracks t "
                                 "left join owners.track_meta m on m.org_id = t.org_id and m.isrc = t.isrc")}

    # ---- fallbacks for a video without an ISRC
    t_isrc = collections.defaultdict(collections.Counter)
    prof = collections.defaultdict(collections.Counter)
    for r in rows:
        v = D(r['Ставка'])
        if r['ISRC'] and not is_original(r['Трек в ролике']):
            b = base_title(r['Трек в ролике'])
            if b:
                t_isrc[b][r['ISRC']] += v
        p = str((dump.get(r['id']) or {}).get('profile_id') or '')
        if r['ISRC'] and p:
            prof[(p, r['Месяц'])][r['ISRC']] += v
    amap = {}
    if arg('isrc-map'):
        with open(arg('isrc-map'), encoding='utf-8-sig', newline='') as f:
            for x in csv.DictReader(f, delimiter=';'):
                c = (x.get('ISRC-кандидат') or '').split(',')[0].strip()
                if c and (x.get('Класс') or '').startswith('A'):
                    amap[x['id']] = c

    def fallback(r):
        if not is_original(r['Трек в ролике']):
            c = t_isrc.get(base_title(r['Трек в ролике']))
            if c:
                return 'same_title', c.most_common(1)[0][0]
        if r['id'] in amap:
            return 'agent', amap[r['id']]
        p = str((dump.get(r['id']) or {}).get('profile_id') or '')
        c = prof.get((p, r['Месяц'])) if p else None
        if c:
            i, v = c.most_common(1)[0]
            if v >= D('0.7') * sum(c.values()):
                return 'profile', i
        return None, None

    def payer(tenant, isrc):
        if tenant in ('0to8', 'Echo8'):
            return tenant, 'тенант'
        if book.get(isrc) in ('0to8', 'Echo8'):
            return book[isrc], 'лейбл Believe'
        if isrc in zero0:
            return '0to8', 'сплит zero-erp 0to8'
        return '0to8', 'по умолчанию'

    def title_of(i):
        t = btitle.get(i)
        if t:
            return t[0], t[1]
        return (erp.get(i) or zero0.get(i) or ''), ''

    videos, agg, unres = [], {}, []
    for r in rows:
        v, mo, isrc, m = D(r['Ставка']), r['Месяц'], r['ISRC'], r['Как найдено']
        if not isrc:
            m2, i2 = fallback(r)
            if i2:
                m, isrc = m2, i2
        if not isrc:
            unres.append(r)
            continue
        pay, pay_how = payer(r['Тенант'], isrc)
        conf = confidence(m)
        known = 'Believe' if isrc in book else 'ERP' if isrc in erp else 'zero-erp' if isrc in zero0 else 'нет'
        videos.append((r['id'], mo, r['Тенант'], pay, pay_how, isrc, HOW.get(how_group(m), m), m, conf,
                       r['Трек в ролике'], r['Артист в ролике'], r['Ссылка'], r['unavailable'], v))
        k = (mo, pay, isrc)
        a = agg.setdefault(k, {'v': D(0), 'n': 0, 'conf': collections.defaultdict(D), 'how': collections.defaultdict(D),
                               'tenants': collections.defaultdict(D), 'unav': D(0), 'known': known, 'titles': collections.Counter()})
        a['v'] += v
        a['n'] += 1
        a['conf'][conf] += v
        a['how'][HOW.get(how_group(m), m)] += v
        a['tenants'][r['Тенант'] + ('' if pay_how == 'тенант' else ' → ' + pay_how)] += v
        if r['unavailable']:
            a['unav'] += v
        a['titles'][r['Трек в ролике']] += 1

    def money(x):
        return format(x.quantize(D('0.01')), 'f')

    # ---- the files: one per month and payer, ISRC;Месяц;Сумма;Комментарий
    lines = []
    files = collections.defaultdict(list)
    for (mo, pay, isrc), a in sorted(agg.items()):
        low = a['conf'].get('низкая', D(0)) + a['conf'].get('средняя', D(0))
        com = 'zero-erp промо, роликов: %d' % a['n'] + (', по названию или догадке: %s' % money(low) if low else '')
        files[(mo, pay)].append((isrc, mo, money(a['v']), com))
        t, art = title_of(isrc)
        worst = 'низкая' if a['conf'].get('низкая') else 'средняя' if a['conf'].get('средняя') else 'высокая'
        lines.append((mo, pay, isrc, t, art, a['known'], money(a['v']), a['n'], worst,
                      money(a['conf'].get('высокая', D(0))), money(a['conf'].get('средняя', D(0))), money(a['conf'].get('низкая', D(0))),
                      '; '.join('%s %s' % (k, money(x)) for k, x in sorted(a['how'].items(), key=lambda kv: -kv[1])),
                      '; '.join('%s %s' % (k, money(x)) for k, x in sorted(a['tenants'].items(), key=lambda kv: -kv[1])),
                      money(a['unav']), a['titles'].most_common(1)[0][0]))
    for (mo, pay), fl in files.items():
        with open(os.path.join(out, 'по месяцам', '%s %s.csv' % (mo, pay)), 'w', encoding='utf-8', newline='') as f:
            w = csv.writer(f, delimiter=';')
            w.writerow(['ISRC', 'Месяц', 'Сумма', 'Комментарий'])
            w.writerows(fl)

    def write(name, head, data):
        with open(os.path.join(out, name), 'w', encoding='utf-8-sig', newline='') as f:
            w = csv.writer(f, delimiter=';')
            w.writerow(head)
            w.writerows(data)

    write('строки.csv', ['Месяц', 'Плательщик', 'ISRC', 'Трек (каталог)', 'Артист (Believe)', 'ISRC известен', 'Сумма', 'Роликов',
                         'Худшая уверенность', 'Высокая', 'Средняя', 'Низкая', 'Как найдено', 'Тенант → плательщик',
                         'Из них unavailable', 'Трек в ролике (частый)'], lines)
    write('на_проверку.csv', ['Месяц', 'Плательщик', 'ISRC', 'Трек (каталог)', 'Артист (Believe)', 'ISRC известен', 'Сумма', 'Роликов',
                              'Худшая уверенность', 'Высокая', 'Средняя', 'Низкая', 'Как найдено', 'Тенант → плательщик',
                              'Из них unavailable', 'Трек в ролике (частый)'],
          sorted([x for x in lines if x[8] != 'высокая' or x[5] == 'нет'], key=lambda x: -D(x[6])))
    write('ролики.csv', ['id', 'Месяц', 'Тенант', 'Плательщик', 'Плательщик как', 'ISRC', 'Как найдено', 'Метод', 'Уверенность',
                         'Трек в ролике', 'Артист в ролике', 'Ссылка', 'unavailable', 'Ставка'],
          [x[:-1] + (money(x[-1]),) for x in videos])
    un_groups = collections.defaultdict(lambda: [0, D(0), collections.Counter()])
    for r in unres:
        reason = 'original sound' if is_original(r['Трек в ролике']) else HOW.get(r['Как найдено'], r['Как найдено'])
        g = un_groups[(r['Месяц'], reason, r['Трек в ролике'], r['Артист в ролике'])]
        g[0] += 1
        g[1] += D(r['Ставка'])
        g[2][r['Тенант']] += 1
    write('не_распределено.csv', ['Месяц', 'Причина', 'Трек в ролике', 'Артист в ролике', 'Роликов', 'Сумма', 'Тенант'],
          sorted([(k[0], k[1], k[2], k[3], g[0], money(g[1]), ', '.join(g[2])) for k, g in un_groups.items()],
                 key=lambda x: (x[0], -D(x[5]))))
    write('не_распределено_ролики.csv', ['id', 'Месяц', 'Тенант', 'Причина', 'Трек в ролике', 'Артист в ролике', 'Ссылка', 'unavailable', 'Ставка'],
          [(r['id'], r['Месяц'], r['Тенант'], 'original sound' if is_original(r['Трек в ролике']) else HOW.get(r['Как найдено'], r['Как найдено']),
            r['Трек в ролике'], r['Артист в ролике'], r['Ссылка'], r['unavailable'], r['Ставка']) for r in unres])

    # ---- per month
    months = sorted({r['Месяц'] for r in rows})
    per = []
    tot = collections.defaultdict(D)
    for mo in months:
        allv = sum((D(r['Ставка']) for r in rows if r['Месяц'] == mo), D(0))
        vv = [x for x in videos if x[1] == mo]
        uu = [r for r in unres if r['Месяц'] == mo]
        s = lambda it: sum(it, D(0))  # noqa: E731
        row = {
            'Месяц': mo, 'Роликов': sum(1 for r in rows if r['Месяц'] == mo), 'Всего': allv,
            'Внесено': s(x[-1] for x in vv), '0to8': s(x[-1] for x in vv if x[3] == '0to8'),
            'Echo8': s(x[-1] for x in vv if x[3] == 'Echo8'),
            'Высокая': s(x[-1] for x in vv if x[8] == 'высокая'), 'Средняя': s(x[-1] for x in vv if x[8] == 'средняя'),
            'Низкая': s(x[-1] for x in vv if x[8] == 'низкая'),
            'Плательщик не по тенанту': s(x[-1] for x in vv if x[4] != 'тенант'),
            'ISRC нет ни в Believe, ни в ERP': s(x[-1] for x in vv if x[5] not in book and x[5] not in erp and x[5] not in zero0),
            'Не распределено': s(D(r['Ставка']) for r in uu),
            '…original sound': s(D(r['Ставка']) for r in uu if is_original(r['Трек в ролике'])),
            '…нет названия': s(D(r['Ставка']) for r in uu if not is_original(r['Трек в ролике']) and r['Как найдено'] == 'no_title'),
            '…название не найдено': s(D(r['Ставка']) for r in uu if not is_original(r['Трек в ролике']) and r['Как найдено'] != 'no_title'),
            'Строк ISRC × плательщик': sum(1 for k in agg if k[0] == mo),
        }
        for k, x in row.items():
            if isinstance(x, D):
                tot[k] += x
            elif k != 'Месяц':
                tot[k] += x
        per.append(row)
    per.append({'Месяц': 'ИТОГО', **tot})
    head = list(per[0].keys())
    write('по_месяцам.csv', head, [[money(r[k]) if isinstance(r[k], D) else r[k] for k in head] for r in per])
    how_tot = collections.defaultdict(D)
    for x in videos:
        how_tot[x[6]] += x[-1]
    write('как_найдено.csv', ['Как найдено', 'Уверенность', 'Сумма'],
          sorted([(k, next(x[8] for x in videos if x[6] == k), money(v)) for k, v in how_tot.items()], key=lambda x: -D(x[2])))
    json.dump({'месяцев': len(months), 'всего': money(tot['Всего']), 'внесено': money(tot['Внесено']),
               'не_распределено': money(tot['Не распределено']), 'файлов': len(files)},
              open(os.path.join(out, 'summary.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(json.dumps({'всего': money(tot['Всего']), 'внесено': money(tot['Внесено']), 'не_распределено': money(tot['Не распределено']),
                      'высокая': money(tot['Высокая']), 'средняя': money(tot['Средняя']), 'низкая': money(tot['Низкая']),
                      'файлов': len(files)}, ensure_ascii=False))


if __name__ == '__main__':
    main()
