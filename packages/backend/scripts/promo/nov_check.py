"""Check a month's advertising workbook by sublabel («adv_expenses_by_sublabel_<month>.xlsx»: a sheet per Believe label
string with «Артист; Распределено», and «Не распределено» with the links) against the promo download of zero-erp.

READ-ONLY on every source:
  - `ролики_все.csv` of `promo_vs_main.py --from M --to M --zero-heads …` (every counted video of the month: its ISRC,
    found by its own ISRC or by title, also without a split)
  - `--zero-heads <splits-heads.json>` (`zero-sync/fetch-splits.ts --view heads`): the current split of zero-erp per track
  - ERP PostgreSQL (SELECT): splits.*, owners.artists / owners; ClickHouse (SELECT): the last Believe label string per ISRC
  - the workbook (read with `scripts/mvp/xl.py`, the cached values)

A video goes to the sheet of the last Believe label string of its ISRC (an ISRC not in the Believe lines yet: «(нет в
отчётах Believe)»), then over a split: zero-erp's current one first (the rows that are not the label's share, not the
label / sublabel role, share > 0; `--zero-buyouts drop` leaves out the sellers of a buyout), else the ERP split of the month
(no MC, no zero share, no label owner), the shares normalised. Names are compared normalised (case, accents, signs).

Writes into --out: листы.csv, артисты_по_листам.csv, артисты_всего.csv, не_раскидано.csv, файл_не_распределено.csv,
summary.json. CSV is `;`, UTF-8 with BOM.

  python3 -I packages/backend/scripts/promo/nov_check.py <ролики_все.csv> <workbook.xlsx> --zero-heads <splits-heads.json>
      --out <dir> [--zero-buyouts keep|drop]
"""
import csv, collections, json, os, re, sys, unicodedata
from decimal import Decimal as D

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mvp'))
from stores import ch, psql  # noqa: E402
import xl  # noqa: E402

Q = D('0.01')


def arg(name, default=None):
    return sys.argv[sys.argv.index('--' + name) + 1] if '--' + name in sys.argv else default


def nt(s):
    if isinstance(s, float):  # a name of digits comes from the workbook as a number
        s = str(int(s)) if s.is_integer() else str(s)
    s = unicodedata.normalize('NFKD', s or '')
    s = ''.join(c for c in s if not unicodedata.combining(c)).lower()
    return ' '.join(re.sub(r'[^0-9a-zа-яё]+', ' ', s).split())


VER_RE = re.compile(r'\b(super slowed|ultra slowed|mega slowed|over slowed|slowed reverb|slowed|super sped up|ultra sped up|sped up|'
                    r'speed up|extended|instrumental|reverb|nightcore|tiktok version|version|remix|alt|vocal)\b')
SPLIT_RE = re.compile(r'\s*(?:,|&|/|;|\+|\bx\b|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b|\bvs\.?)\s*', re.I)
NOT_ARTIST = re.compile(r'^(mc\b.*|.*\bmc|0to8|echo8|zerotoinfinity|unknown|original sound|)$')


ORIGINAL = re.compile(r'(original sound|original audio|som original|sonido original|son original|suara asli|оригинальн\w* звук|'
                      r'originalton|suono originale|orijinal ses|nhac nen|เสียงต้นฉบับ|الصوت الأصلي|오리지널 사운드|オリジナル|原声|原聲|'
                      r'audio original|оригинал)', re.I)


def is_original(t):
    return bool(ORIGINAL.search(t or '')) or bool(ORIGINAL.search(nt(t)))


def base_title(t):
    return ' '.join(VER_RE.sub(' ', nt(t)).split())


def artist_names(s):
    return [x.strip() for x in SPLIT_RE.split(s or '') if not NOT_ARTIST.match(nt(x))]


def sheet_key(s):
    """«0to8  -  77 Records» (a sheet name cannot hold «/») and «0to8 / 77 Records» are one label string."""
    return ' '.join(re.sub(r'\s+[-/]\s+|/', ' / ', s or '').split()).lower()


def link_key(u):
    u = (u or '').strip().split('?')[0].rstrip('/')
    return re.sub(r'^https?://(www\.|m\.)?', '', u).lower()


def main():
    if len(sys.argv) < 3 or not arg('zero-heads') or not arg('out'):
        raise SystemExit(__doc__)
    rows_csv, book = sys.argv[1], os.path.expanduser(sys.argv[2])
    out = arg('out')
    os.makedirs(out, exist_ok=True)
    drop_bought = arg('zero-buyouts', 'drop') == 'drop'
    keep_mc = '--keep-mc' in sys.argv  # by default an MC bears nothing (the ERP's is_mc, the workbook's rule)

    with open(rows_csv, encoding='utf-8-sig', newline='') as f:
        rows = list(csv.DictReader(f, delimiter=';'))
    month = rows[0]['Месяц'] if rows else ''

    # ---- zero-erp splits (current heads)
    zero = {}
    for r in json.load(open(os.path.expanduser(arg('zero-heads')), encoding='utf-8'))['rows']:
        s = r.get('split') or {}
        bought = set(s.get('buyoutParticipantIds') or [])
        w = collections.defaultdict(D)
        for p in s.get('participants') or []:
            pct = D(str(p.get('sharePercent') or '0'))
            if p.get('isLabelShare') or p.get('role') in ('label', 'sublabel') or pct <= 0:
                continue
            if drop_bought and p.get('participantId') in bought:
                continue
            if not keep_mc and NOT_ARTIST.match(nt((p.get('identity') or {}).get('participantName'))):
                continue
            w[(p.get('identity') or {}).get('participantName') or p.get('participantId')] += pct
        zero[r['trackIsrc']] = (w, str(s.get('effectiveFrom') or '')[:7], r.get('trackTitle') or '')

    # ---- ERP splits
    art = {i: (p, o) for i, p, o in psql("select id, pseudonym, coalesce(owner_id,'') from owners.artists")}
    label_owners = {i for i, k in psql('select id, kind from owners.owners') if k == 'label'}
    splits = collections.defaultdict(list)
    for sid, isrc, vf, vt in psql("select id, isrc, valid_from, coalesce(valid_to::text,'') from splits.splits"):
        splits[isrc].append((vf[:7], vt[:7] if vt else '9999-99', sid))
    shares = collections.defaultdict(list)
    for sid, a, pct, mc in psql('select split_id, artist_id, percent, is_mc from splits.split_shares'):
        shares[sid].append((a, D(pct), mc == 't'))

    def erp_w(isrc, mo):
        for vf, vt, sid in splits.get(isrc, []):
            if vf <= mo < vt:
                w = collections.defaultdict(D)
                for a, p, mc in shares[sid]:
                    if p and not mc and art.get(a, ('', ''))[1] not in label_owners:
                        w[art.get(a, (a, ''))[0]] += p
                return w
        return None

    label, bel_artist = {}, {}
    for r in ch("SELECT isrc, argMax(label_name, sales_month) AS l, argMax(artist_name, sales_month) AS a FROM rows "
                "WHERE isrc != '' GROUP BY isrc FORMAT JSONEachRow"):
        label[r['isrc']], bel_artist[r['isrc']] = r['l'], r['a']

    # fallbacks of a video without an ISRC or a split: the ISRC of other videos of the same title (by money), the ISRC
    # an operator / agent found for it (--isrc-map: id;ISRC-кандидат;Класс, class «A…» only), then the artists the video
    # names (else the artists most videos of its title name, ≥ 70 % of their money), equally
    t_isrc = collections.defaultdict(collections.Counter)
    t_names = collections.defaultdict(collections.Counter)
    for r in rows:
        if is_original(r['Трек в ролике']):
            continue
        b, v = base_title(r['Трек в ролике']), D(r['Ставка'])
        if b and r['ISRC']:
            t_isrc[b][r['ISRC']] += v
        nm = tuple(sorted(artist_names(r['Артист в ролике']) or artist_names(bel_artist.get(r['ISRC'], ''))))
        if b and nm:
            t_names[b][nm] += v
    isrc_map = {}
    if arg('isrc-map'):
        with open(arg('isrc-map'), encoding='utf-8-sig', newline='') as f:
            for x in csv.DictReader(f, delimiter=';'):
                c = (x.get('ISRC-кандидат') or '').split(',')[0].strip()
                if c and (x.get('Класс') or '').startswith('A'):
                    isrc_map[x['id']] = c

    def names_of(r):
        nm = artist_names(r['Артист в ролике']) or artist_names(bel_artist.get(r['ISRC'], ''))
        if is_original(r['Трек в ролике']) or not r['Трек в ролике'].strip():
            # an original sound names its uploader: only a known artist counts
            nm = [n for n in nm if nt(n) in known]
            return (nm, 'original sound известного артиста') if nm else ([], '')
        nm = [n for n in nm if nt(n) in known]  # only a name of an ERP pseudonym, a zero-erp participant or a workbook artist (not a TikTok profile)
        if nm:
            return nm, 'имена в ролике'
        c = t_names.get(base_title(r['Трек в ролике']))
        if c:
            top, v = c.most_common(1)[0]
            top = [n for n in top if nt(n) in known]
            if top and v >= D('0.7') * sum(c.values()):
                return top, 'имена роликов того же названия'
        return [], ''

    # ---- the workbook
    wb = xl.load(book)
    wb_art = collections.defaultdict(D)    # (sheet key, nt artist) -> amount
    wb_name = {}
    wb_sheet = collections.defaultdict(D)
    sheet_shown = {}
    for name in wb:
        if name in ('Summary', 'Не распределено'):
            continue
        k = sheet_key(name)
        sheet_shown[k] = name
        for r in list(xl.rows(wb[name]))[1:]:
            if not r or not r[0] or r[0] == 'Итого' or not isinstance(r[1], float):
                continue
            wb_art[(k, nt(r[0]))] += D(str(r[1]))
            wb_name.setdefault(nt(r[0]), str(int(r[0]) if isinstance(r[0], float) else r[0]).strip())
            wb_sheet[k] += D(str(r[1]))
    wb_un = {}  # link -> (reason, title, amount)
    un_rows = list(xl.rows(wb['Не распределено'])) if 'Не распределено' in wb else []
    start = next((i for i, r in enumerate(un_rows) if r and r[0] == 'Причина' and len(r) > 1 and r[1] == 'Ссылка'), None)
    for r in un_rows[(start + 1) if start is not None else len(un_rows):]:
        r = list(r) + [None] * 4
        if r[0] and r[1]:
            wb_un[link_key(r[1])] = (r[0], r[2] or '', D(str(r[3] or 0)))

    known = set(wb_name) | {nt(p) for p, _ in art.values()} | {nt(n) for w, _, _ in zero.values() for n in w}
    # ---- our allocation
    ours = collections.defaultdict(D)       # (sheet key, nt artist) -> amount
    our_cnt = collections.Counter()
    our_src = collections.defaultdict(set)
    our_name = {}
    our_sheet = collections.defaultdict(lambda: [D(0), D(0)])  # allocated, not
    not_alloc = []
    by_src = collections.defaultdict(D)
    total = D(0)
    by_link = {}
    for r in rows:
        v = D(r['Ставка'])
        total += v
        isrc = r['ISRC']
        how0 = ''
        if not isrc and not is_original(r['Трек в ролике']):
            b = base_title(r['Трек в ролике'])
            if r['id'] in isrc_map:
                isrc, how0 = isrc_map[r['id']], 'ISRC по каталогу (агент)'
            elif b in t_isrc:
                isrc, how0 = t_isrc[b].most_common(1)[0][0], 'ISRC роликов того же названия'
        k = sheet_key(label.get(isrc) or ('(нет в отчётах Believe)' if isrc else '(нет ISRC)'))
        sheet_shown.setdefault(k, label.get(isrc) or k)
        by_link[link_key(r['Ссылка'])] = (r, k)
        w, src = None, ''
        if isrc in zero and zero[isrc][0]:
            w, src = zero[isrc][0], 'zero-erp'
        if not w and isrc:
            w = erp_w(isrc, r['Месяц'])
            if w and not keep_mc:
                w = {n: p for n, p in w.items() if not NOT_ARTIST.match(nt(n))} or None
            src = 'ERP' if w else ''
        if w and how0:
            src += ' (' + how0 + ')'
        if not w:
            nm, how = names_of(r)
            if nm:
                w, src = {n: D(1) for n in nm}, 'поровну: ' + how
        if w:
            by_src[src.split(' (')[0] if not src.startswith('поровну') else src] += v
        if not w:
            why = 'нет ISRC (' + r['Как найдено'] + ')' if not isrc else (
                'в сплите zero-erp только лейбл' if isrc in zero else 'нет сплита ни в zero-erp, ни в ERP')
            not_alloc.append((r, k, why))
            our_sheet[k][1] += v
            continue
        t = sum(w.values())
        parts = [(n, (v * p / t).quantize(Q)) for n, p in w.items()]
        big = max(range(len(parts)), key=lambda i: parts[i][1])
        parts[big] = (parts[big][0], parts[big][1] + v - sum(x for _, x in parts))
        for n, x in parts:
            ours[(k, nt(n))] += x
            our_cnt[(k, nt(n))] += 1
            our_src[(k, nt(n))].add(src)
            our_name.setdefault(nt(n), n)
        our_sheet[k][0] += v

    def write(fname, head, body):
        with open(os.path.join(out, fname), 'w', encoding='utf-8-sig', newline='') as f:
            w = csv.writer(f, delimiter=';')
            w.writerow(head)
            w.writerows(body)

    def show(n):
        return wb_name.get(n) or our_name.get(n) or n

    keys = sorted(set(wb_sheet) | set(our_sheet), key=lambda k: -(wb_sheet.get(k, 0) + our_sheet[k][0]))
    body = [[sheet_shown.get(k, k), wb_sheet.get(k, D(0)), our_sheet[k][0], our_sheet[k][1],
             our_sheet[k][0] - wb_sheet.get(k, D(0))] for k in keys]
    body.append(['ИТОГО', sum(wb_sheet.values()), sum(x[0] for x in our_sheet.values()),
                 sum(x[1] for x in our_sheet.values()), sum(x[0] for x in our_sheet.values()) - sum(wb_sheet.values())])
    write('листы.csv', ['Лист (лейбл Believe)', 'Файл: распределено', 'Дамп: раскидано', 'Дамп: не раскидано',
                       'Разница (дамп − файл)'], body)

    ak = sorted(set(wb_art) | set(ours), key=lambda k: -abs(ours.get(k, 0) - wb_art.get(k, 0)))
    write('артисты_по_листам.csv', ['Лист', 'Артист', 'Файл', 'Дамп', 'Разница (дамп − файл)', 'Роликов', 'Сплит'],
          [[sheet_shown.get(k[0], k[0]), show(k[1]), wb_art.get(k, D(0)), ours.get(k, D(0)),
            ours.get(k, D(0)) - wb_art.get(k, D(0)), our_cnt.get(k, 0), ', '.join(sorted(our_src.get(k, ())))]
           for k in ak if abs(ours.get(k, 0) - wb_art.get(k, 0)) >= D('0.01') or k in wb_art])
    tot_wb, tot_us, sh_wb, sh_us = collections.defaultdict(D), collections.defaultdict(D), collections.defaultdict(set), collections.defaultdict(set)
    for (k, n), x in wb_art.items():
        tot_wb[n] += x
        sh_wb[n].add(sheet_shown.get(k, k))
    for (k, n), x in ours.items():
        tot_us[n] += x
        sh_us[n].add(sheet_shown.get(k, k))
    nk = sorted(set(tot_wb) | set(tot_us), key=lambda n: -abs(tot_us.get(n, 0) - tot_wb.get(n, 0)))
    body = [[show(n), tot_wb.get(n, D(0)), tot_us.get(n, D(0)), tot_us.get(n, D(0)) - tot_wb.get(n, D(0)),
             ', '.join(sorted(sh_wb.get(n, ()))), ', '.join(sorted(sh_us.get(n, ())))] for n in nk]
    body.append(['ИТОГО', sum(tot_wb.values()), sum(tot_us.values()), sum(tot_us.values()) - sum(tot_wb.values()), '', ''])
    write('артисты_всего.csv', ['Артист', 'Файл', 'Дамп', 'Разница (дамп − файл)', 'Листы в файле', 'Листы по дампу'], body)

    write('не_раскидано.csv', ['id', 'Лист', 'Причина', 'ISRC', 'Как найдено', 'Трек в ролике', 'Артист в ролике', 'Ставка',
                              'Ссылка', 'В файле: не распределено'],
          [[r['id'], sheet_shown.get(k, k), why, r['ISRC'], r['Как найдено'], r['Трек в ролике'], r['Артист в ролике'],
            r['Ставка'], r['Ссылка'], (wb_un.get(link_key(r['Ссылка'])) or ('',))[0]]
           for r, k, why in sorted(not_alloc, key=lambda x: -D(x[0]['Ставка']))])
    body = []
    for lk, (why, title, amt) in wb_un.items():
        r, k = by_link.get(lk, (None, None))
        body.append([why, title, amt, lk, 'да' if r else 'нет в дампе', (r or {}).get('ISRC', ''),
                     (r or {}).get('Как найдено', ''), (r or {}).get('Ставка', ''), sheet_shown.get(k, k) if k else ''])
    write('файл_не_распределено.csv', ['Причина в файле', 'Название', 'Сумма', 'Ссылка', 'Ролик в дампе', 'ISRC (дамп)',
                                       'Как найдено', 'Ставка (дамп)', 'Лист по дампу'], body)

    links_wb_un = set(wb_un)
    S = {'месяц': month, 'роликов': len(rows), 'дамп_всего': str(total),
         'файл_распределено': str(sum(wb_sheet.values())),
         'файл_не_распределено': str(sum(x[2] for x in wb_un.values())),
         'дамп_раскидано': str(sum(x[0] for x in our_sheet.values())),
         'дамп_не_раскидано': str(sum(x[1] for x in our_sheet.values())),
         'не_раскидано_и_в_файле_тоже': str(sum(D(r['Ставка']) for r, _, _ in not_alloc if link_key(r['Ссылка']) in links_wb_un)),
         'ссылок_файла_не_в_дампе': sum(1 for lk in wb_un if lk not in by_link),
         'раскидано_как': {k: str(v) for k, v in sorted(by_src.items(), key=lambda kv: -kv[1])},
         'zero_buyouts': 'drop' if drop_bought else 'keep', 'mc': 'keep' if keep_mc else 'drop', 'файлы': out}
    json.dump(S, open(os.path.join(out, 'summary.json'), 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
    print(json.dumps(S, indent=1, ensure_ascii=False))


main()
