"""What every pseudonym should have borne for the promo of zero-erp, against Main, per pseudonym × video month.

READ-ONLY on every source:
  - the promo download of zero-erp (`zero-sync/fetch-promo.ts`, json with `rows`)
  - `--tenant-ids <csv>`: the screen's own export under 0to8 (column `ID` first): a «-» row listed there is 0to8, one not
    listed (id up to the largest of the export) is Echo8, a newer one is «0to8?» (counted as 0to8, marked)
  - `--main <json>`: the advertising rows of a Main workbook (records: nickname, artistId, spendMonth, gross, charged), e.g.
    `data/mvp-load/zero-ads/main-2026-11-28.json`; the video month = the Main spend month − 1 (as in D-310)
  - ERP PostgreSQL (SELECT): owners.artists / owners / tracks / track_meta, splits.*; ClickHouse (SELECT): Believe titles

A video (not a duplicate, USD, a rate > 0, a date in the window; `unavailable` ones are counted, marked) goes to an ISRC:
  isrc            its own ISRC, the ERP has a split of the video month
  music_id        no own ISRC: the ISRC most videos of the same TikTok sound (`music_id`) carry
  title           no ISRC (or its ISRC has no split: `isrc_bad→title`): the title without the version words equals a
                  catalog title (ERP tracks, track meta, Believe lines), narrowed by the artist names of the video
                  (raw ∪ Spotify; a sound author's nickname simply does not narrow), then by the exact version; several
                  ISRCs only when their split of the month is the same (`ambiguous` otherwise)
  fuzzy           no exact title: an artist of the video is an ERP pseudonym, and one of its split ISRCs has a title at
                  least FUZZY (0.86) alike (difflib), unique by split; listed in `нечёткие.csv` with the score
  …→top          a title of several ISRCs with different splits: the one with the most promo money by ISRC
  …near_split    the ISRC has no split at the video month: the nearest version (first after, else last before)
  original_sound→artist  «original sound» (and its translations) by exactly one ERP pseudonym: all on it
  (the last three and fuzzy are «догадки» in the totals)
  not_found / ambiguous / no_split / no_title  left out, grouped in `не_сопоставлено.csv`
then over the split of the video month: no MC row, no zero share, no row of a label owner, the shares normalised
(the same as `facade/ads.ts`; recovery 100 %, buyouts not applied).

  python3 -I packages/backend/scripts/promo/promo_vs_main.py <promo.json> --tenant-ids <export.csv> --main <main.json>
      [--sublabels <Саблейблы … что внести в Main.xlsx>] [--zero-heads <splits-heads.json>] [--from 2025-12] [--to 2026-10] [--out data/promo/vs-main/<date>]
"""
import csv, collections, difflib, json, os, re, sys, unicodedata
from decimal import Decimal as D

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mvp'))
from stores import ROOT, ch, psql  # noqa: E402

FUZZY = 0.86


def arg(name, default=None):
    return sys.argv[sys.argv.index('--' + name) + 1] if '--' + name in sys.argv else default


def shift(mo, k):
    y, m = map(int, mo.split('-'))
    m += k
    y += (m - 1) // 12
    m = (m - 1) % 12 + 1
    return '%d-%02d' % (y, m)


def nt(s):
    s = unicodedata.normalize('NFKD', s or '')
    s = ''.join(c for c in s if not unicodedata.combining(c)).lower()
    return ' '.join(re.sub(r'[^0-9a-zа-яё]+', ' ', s).split())


VER = ['super slowed', 'ultra slowed', 'over slowed', 'slowed reverb', 'slowed', 'super sped up', 'ultra sped up', 'sped up',
       'speed up', 'extended', 'instrumental', 'reverb', 'nightcore', 'tiktok version', 'versions', 'version', 'advanced']
VER_RE = re.compile(r'\b(' + '|'.join(VER) + r')\b')


def split_title(t):
    n = nt(t)
    return ' '.join(VER_RE.sub(' ', n).split()), tuple(sorted(set(VER_RE.findall(n))))


def names(s):
    return {nt(x) for x in re.split(r'\s*(?:,|&|/|\bx\b|\bfeat\.?|\bft\.?|\bwith\b|\band\b)\s*', s or '', flags=re.I) if nt(x)}


def norm_isrc(v):
    v = re.sub(r'[^A-Za-z0-9]', '', str(v or '')).upper()
    return v if re.fullmatch(r'[A-Z]{2}[A-Z0-9]{3}[0-9]{7}', v) else ''


def main():
    if len(sys.argv) < 2 or sys.argv[1].startswith('--') or not arg('main'):
        raise SystemExit(__doc__)
    src = sys.argv[1]
    W0, W1 = arg('from', '2025-12'), arg('to', '2026-10')
    data = json.load(open(src, encoding='utf-8'))
    fetched = (data.get('fetchedAt') or '')[:10]
    out = arg('out') or os.path.join(ROOT, 'data', 'promo', 'vs-main', fetched or 'download')
    os.makedirs(out, exist_ok=True)

    # ---- ERP
    art = {i: (p, o, m) for i, p, o, m in psql(
        "select id, pseudonym, coalesce(owner_id,''), coalesce(merged_into,'') from owners.artists")}

    def canon(a):
        k = 0
        while a in art and art[a][2] and k < 10:
            a, k = art[a][2], k + 1
        return a
    label_owners = {i for i, k in psql('select id, kind from owners.owners') if k == 'label'}
    splits = collections.defaultdict(list)
    for sid, isrc, vf, vt in psql("select id, isrc, valid_from, coalesce(valid_to::text,'') from splits.splits"):
        splits[isrc].append((vf[:7], vt[:7] if vt else '9999-99', sid))
    shares = collections.defaultdict(list)
    for sid, a, pct, mc in psql('select split_id, artist_id, percent, is_mc from splits.split_shares'):
        shares[sid].append((a, D(pct), mc == 't'))

    wcache = {}

    def weights(isrc, mo):
        key = (isrc, mo)
        if key in wcache:
            return wcache[key]
        res = ('no_split', {})
        for vf, vt, sid in splits.get(isrc, []):
            if vf <= mo < vt:
                w = collections.defaultdict(D)
                for a, p, mc in shares[sid]:
                    if p == 0 or mc:
                        continue
                    c = canon(a)
                    if art.get(c, ('', '', ''))[1] in label_owners:
                        continue
                    w[c] += p
                if not w:
                    res = ('no_artist', {})
                else:
                    t = sum(w.values())
                    res = ('allocated', {a: p / t for a, p in w.items()})
                break
        wcache[key] = res
        return res

    def weights_near(isrc, mo):
        """No split at the month: the nearest version (the first one after the month, else the last one before)."""
        sl = sorted(splits.get(isrc, []))
        if not sl:
            return 'no_split', {}, ''
        after = [x for x in sl if x[0] > mo]
        vf = (after[0] if after else sl[-1])[0]
        st, w = weights(isrc, vf)
        return st, w, vf

    titles = collections.defaultdict(set)
    shown = {}
    anames = collections.defaultdict(set)

    def addt(i, t):
        if i and t:
            titles[i].add(split_title(t))
            shown.setdefault(i, t)
    for i, t, v in psql("select isrc, coalesce(title,''), coalesce(version,'') from owners.track_meta"):
        addt(i, t)
        if v and v.lower() not in t.lower():
            addt(i, '%s %s' % (t, v))
    for i, t in psql('select isrc, title from owners.tracks where isrc is not null'):
        addt(i, t)
    for r in ch("SELECT isrc, track_title, artist_name FROM rows WHERE isrc != '' GROUP BY isrc, track_title, artist_name FORMAT JSONEachRow"):
        addt(r['isrc'], r['track_title'])
        anames[r['isrc']] |= names(r['artist_name'])
    if arg('zero-heads'):  # the tracks of zero-erp (new releases not in the Believe lines yet): titles and artists
        for r in json.load(open(os.path.expanduser(arg('zero-heads')), encoding='utf-8'))['rows']:
            i = norm_isrc(r.get('trackIsrc'))
            addt(i, r.get('trackTitle'))
            if i:
                anames[i] |= names(r.get('releaseArtistName'))
                for p_ in ((r.get('split') or {}).get('participants') or []):
                    anames[i] |= names((p_.get('identity') or {}).get('participantName'))
    by_pseud = collections.defaultdict(set)  # normalised pseudonym -> split ISRCs
    for i, sl in splits.items():
        for _, _, sid in sl:
            for a, _, _ in shares[sid]:
                if a in art:
                    n = nt(art[canon(a)][0])
                    anames[i].add(n)
                    by_pseud[n].add(i)
    bybase = collections.defaultdict(set)
    for i, ts in titles.items():
        for b, _ in ts:
            bybase[b].add(i)

    def pick(cands, an, vs, base, mo, exact_artist):
        cv = {i for i in cands if (base, vs) in titles[i]}
        c = cv or cands
        al = {}
        for i in c:
            st, w = weights(i, mo)
            if st == 'allocated':
                al[i] = tuple(sorted((a, round(p, 6)) for a, p in w.items()))
        if not al:
            for i in sorted(c, key=lambda i: (-isrc_money.get(i, 0), i)):
                st, w, _ = weights_near(i, mo)
                if st == 'allocated':
                    return 'found→near_split', i, w
            return 'found_no_split', sorted(c)[0], None
        if len(set(al.values())) == 1:
            i = sorted(al)[0]
            return ('exact' if exact_artist else 'no_artist_check'), i, weights(i, mo)[1]
        top = sorted(al, key=lambda i: (-isrc_money.get(i, 0), i))
        if isrc_money.get(top[0], 0) > 0:
            return 'ambiguous→top', top[0], weights(top[0], mo)[1]
        return 'ambiguous', None, None

    def match(title, artists, mo):
        base, vs = split_title(title)
        if not base:
            return 'no_title', None, None, None
        c = bybase.get(base, set())
        if c:
            ca = {i for i in c if artists & anames[i]} if artists else set()
            how, i, w = pick(ca or c, artists, vs, base, mo, bool(ca))
            return 'title_' + how, i, w, None
        # fuzzy: only inside the split ISRCs of a pseudonym the video names
        cands = set()
        for n in artists:
            cands |= by_pseud.get(n, set())
        best, score = set(), 0.0
        for i in cands:
            for b, _ in titles.get(i, ()):
                s = difflib.SequenceMatcher(None, base, b).ratio()
                if s > score + 1e-9:
                    best, score = {i}, s
                elif abs(s - score) <= 1e-9:
                    best.add(i)
        if best and score >= FUZZY:
            how, i, w = pick(best, artists, vs, base, mo, True)
            return 'fuzzy' + ('' if how == 'exact' else '_' + how), i, w, round(score, 3)
        return 'not_found', None, None, (round(score, 3) if best else None)

    # ---- tenants
    ids0, max0 = set(), 0
    if arg('tenant-ids'):
        with open(os.path.expanduser(arg('tenant-ids')), encoding='utf-8-sig', newline='') as f:
            rd = csv.reader(f)
            next(rd)
            ids0 = {r[0].strip() for r in rd if r and r[0].strip().isdigit()}
        max0 = max(int(i) for i in ids0)

    def tenant(r):
        lab = str(r.get('label') or '').strip()
        if lab not in ('', '-'):
            return lab
        rid = str(r.get('id'))
        if not ids0 or rid in ids0:
            return '0to8'
        return 'Echo8' if rid.isdigit() and int(rid) <= max0 else '0to8?'

    # ---- promo: first the money by the videos' own ISRC (the tie-break of a title of several ISRCs)
    isrc_money = collections.defaultdict(D)
    for r in data['rows']:
        i = norm_isrc(r.get('spotify_isrc_formatted')) or norm_isrc(r.get('spotify_isrc'))
        if i and str(r.get('duplicate')).lower() != 'true':
            try:
                isrc_money[i] += D(str(r.get('rate') or '0'))
            except Exception:
                pass
    # the TikTok sound of a video without an ISRC: the ISRC most videos of the same music_id carry
    mid_isrc = collections.defaultdict(collections.Counter)
    for r in data['rows']:
        i = norm_isrc(r.get('spotify_isrc_formatted')) or norm_isrc(r.get('spotify_isrc'))
        if i and r.get('music_id'):
            mid_isrc[str(r['music_id'])][i] += 1
    mid_isrc = {m: c.most_common(1)[0][0] for m, c in mid_isrc.items()}
    pseud = {}  # normalised pseudonym -> artist id (unique only)
    for i, (p_, _, m_) in art.items():
        if not m_:
            pseud.setdefault(nt(p_), set()).add(i)
    ORIGINAL = {'original sound', 'son original', 'som original', 'sonido original', 'suara asli', 'оригинальныи звук',
                'оригинальный звук', 'originalton', 'suono originale'}

    alloc = collections.defaultdict(lambda: collections.defaultdict(D))  # (tenant, nick, month) -> method group -> usd
    stat = collections.defaultdict(lambda: collections.defaultdict(D))   # (tenant, month) -> method -> usd
    skipped = collections.Counter()
    unres = collections.defaultdict(lambda: [0, D(0), set(), None])
    fuzzy = collections.defaultdict(lambda: [0, D(0), set(), None, None])
    rows_alloc = []
    rows_all = []  # every counted video, allocated or not: its ISRC (also without a split) for the checks by label
    unavailable = D(0)
    for r in data['rows']:
        if str(r.get('duplicate')).lower() == 'true':
            skipped['дубль'] += 1
            continue
        if (r.get('currency') or 'USD') != 'USD':
            skipped['не USD'] += 1
            continue
        try:
            v = D(str(r.get('rate') or '0'))
        except Exception:
            v = D(0)
        if v <= 0:
            skipped['ставка 0 / пусто'] += 1
            continue
        if not r.get('promo_date'):
            skipped['нет даты'] += 1
            continue
        mo = r['promo_date'][:7]
        if not (W0 <= mo <= W1):
            skipped['вне окна'] += 1
            continue
        t = tenant(r)
        if str(r.get('unavailable')).lower() == 'true':
            unavailable += v
        isrc = norm_isrc(r.get('spotify_isrc_formatted')) or norm_isrc(r.get('spotify_isrc'))
        by_sound = not isrc and str(r.get('music_id') or '') in mid_isrc
        if by_sound:
            isrc = mid_isrc[str(r['music_id'])]
        title = r.get('track_title_canonical') or r.get('spotify_track_title') or r.get('raw_track_title') or ''
        artists = names(r.get('raw_artist_name')) | names(r.get('spotify_artist_name'))
        score = None
        if isrc:
            st, w = weights(isrc, mo)
            method = ('music_id' if by_sound else 'isrc') if st == 'allocated' else ('music_id_' if by_sound else 'isrc_') + st
            if st == 'no_split':
                m2, i2, w2, s2 = match(title, artists, mo)
                if w2:
                    method, isrc, w, score = 'isrc_bad→' + m2, i2, w2, s2
                else:
                    st3, w3, _ = weights_near(isrc, mo)
                    if st3 == 'allocated':
                        method, w = 'isrc→near_split', w3
        else:
            method, isrc, w, score = match(title, artists, mo)
        if not w and method in ('not_found', 'no_title') and nt(title).startswith(tuple(ORIGINAL)) | (nt(title) in ORIGINAL):
            hit = [next(iter(pseud[n])) for n in artists if len(pseud.get(n, ())) == 1]
            if len(hit) == 1:
                method, w = 'original_sound→artist', {canon(hit[0]): D(1)}
        rows_all.append((r.get('id'), mo, t, isrc or '', method, title, r.get('raw_artist_name') or r.get('spotify_artist_name') or '',
                         r.get('promo_link') or '', 'да' if str(r.get('unavailable')).lower() == 'true' else '', v))
        stat[(t, mo)][method] += v
        stat[(t, mo)]['all'] += v
        group = 'isrc' if method == 'isrc' else 'fuzzy' if 'fuzzy' in method else 'guess' if (
            'near_split' in method or '→top' in method or 'original_sound' in method) else 'title'
        if w:
            for a, p in w.items():
                alloc[(t, a, mo)][group] += v * p
                rows_alloc.append((r.get('id'), mo, t, isrc, method, art.get(a, (a,))[0], v, (v * p).quantize(D('0.0001'))))
            if 'fuzzy' in method:
                f = fuzzy[(nt(r.get('raw_artist_name') or r.get('spotify_artist_name')), title, isrc)]
                f[0] += 1
                f[1] += v
                f[2].add(mo)
                f[3] = score
                f[4] = shown.get(isrc, '')
        else:
            u = unres[(method, nt(r.get('raw_artist_name') or r.get('spotify_artist_name')), nt(title))]
            u[0] += 1
            u[1] += v
            u[2].add(mo)
            u[3] = isrc or u[3]

    # ---- Main (+ the advertising of the sublabels still to be entered into Main)
    main_ = collections.defaultdict(lambda: [D(0), D(0)])
    mnick = {}
    for x in json.load(open(arg('main'), encoding='utf-8'))['records']:
        if not x.get('spendMonth'):
            continue
        a = canon(x['artistId']) if x.get('artistId') else 'nick:' + x['nickname']
        mo = shift(x['spendMonth'], -1)
        if not (W0 <= mo <= W1):
            continue
        main_[(a, mo)][0] += D(str(x['gross']))
        main_[(a, mo)][1] += D(str(x['charged']))
        mnick[a] = x['nickname']
    sub = collections.defaultdict(D)  # (nick, video month) -> «к внесению» of the sublabels' workbook
    sub_label = collections.defaultdict(set)
    if arg('sublabels'):
        import xl  # noqa: E402 (scripts/mvp, stdlib xlsx reader)
        wb = xl.load(os.path.expanduser(arg('sublabels')))
        for sheet in wb:
            if not sheet.startswith('Рек.расходы'):
                continue
            for i, r in enumerate(xl.rows(wb[sheet])):
                r = list(r) + [None] * 8
                if i == 0 or not r[0] or r[0] == 'Grand Total' or not isinstance(r[5], float):
                    continue
                ids_ = pseud.get(nt(r[0]), set())
                a = canon(next(iter(ids_))) if len(ids_) == 1 else 'nick:' + str(r[0]).strip()
                mo = str(r[1])[:7]
                if W0 <= mo <= W1:
                    sub[(a, mo)] += D(str(r[5]))
                    sub_label[a].add(sheet.replace('Рек.расходы ', ''))
                    mnick.setdefault(a, str(r[0]).strip())

    def name(a):
        return art[a][0] if a in art else mnick.get(a, a.replace('nick:', ''))

    months = []
    m = W0
    while m <= W1:
        months.append(m)
        m = shift(m, 1)
    f2 = lambda x: '%.2f' % x  # noqa: E731
    Z = D(0)

    def P(a, mo, grp=None, ten=('0to8', '0to8?')):
        s = Z
        for t in ten:
            d = alloc.get((t, a, mo))
            if d:
                s += sum(d.values(), Z) if grp is None else d.get(grp, Z)
        return s

    def E(a, mo):
        return P(a, mo, ten=('Echo8',))

    def M(a, mo):
        return main_[(a, mo)][0] if (a, mo) in main_ else Z

    def MC(a, mo):
        return main_[(a, mo)][1] if (a, mo) in main_ else Z

    def SB(a, mo):
        return sub.get((a, mo), Z)

    def G(a, mo):  # what Main should hold: Main + the sublabels' «к внесению»
        return M(a, mo) + SB(a, mo)
    nicks = {a for _, a, _ in alloc} | {a for a, _ in main_} | {a for a, _ in sub}
    S_ = lambda f, a: sum((f(a, mo) for mo in months), Z)  # noqa: E731
    tot = {a: {'p': S_(P, a), 'isrc': S_(lambda a, mo: P(a, mo, 'isrc'), a), 'title': S_(lambda a, mo: P(a, mo, 'title'), a),
               'guess': S_(lambda a, mo: P(a, mo, 'fuzzy') + P(a, mo, 'guess'), a), 'main': S_(M, a), 'charged': S_(MC, a),
               'sub': S_(SB, a), 'g': S_(G, a), 'echo': S_(E, a)} for a in nicks}
    nicks = {a for a in nicks if tot[a]['p'] or tot[a]['g'] or tot[a]['echo']}
    order = sorted(nicks, key=lambda a: -max(tot[a]['p'], tot[a]['g']))

    def verdict(p, gg):
        if not gg and not p:
            return ''
        if not gg:
            return 'нет в Main'
        if not p:
            return 'нет в промо'
        r_ = p / gg
        return 'сходится (±10%)' if abs(r_ - 1) <= D('0.1') else 'близко (±30%)' if abs(r_ - 1) <= D('0.3') else \
            'промо больше' if r_ > 1 else 'промо меньше'

    def write(fname, head, body):
        with open(os.path.join(out, fname), 'w', encoding='utf-8-sig', newline='') as f:
            w = csv.writer(f, delimiter=';')
            w.writerow(head)
            w.writerows(body)

    write('итог_по_артистам.csv',
          ['Ник', 'Промо 0to8 всего', 'по ISRC', 'по названию', 'догадки (нечётко, ближайший сплит, оригинальный звук)',
           'Main брутто', 'Саблейблы к внесению', 'Main + саблейблы', 'Разница промо − (Main + саблейблы)', 'Промо / (Main + саблейблы)',
           'Вывод', 'Месяцев с расхождением > 10%', 'Main взято с артиста', 'Саблейбл', 'Промо Echo8 (не в сравнении)', 'artist_id'],
          [[name(a), f2(t['p']), f2(t['isrc']), f2(t['title']), f2(t['guess']), f2(t['main']), f2(t['sub']), f2(t['g']),
            f2(t['p'] - t['g']), ('%.2f' % (t['p'] / t['g'])) if t['g'] else '', verdict(t['p'], t['g']) or 'только Echo8',
            sum(1 for mo in months if abs(P(a, mo) - G(a, mo)) > max(D(10), D('0.1') * max(P(a, mo), G(a, mo)))),
            f2(t['charged']), ', '.join(sorted(sub_label.get(a, ()))), f2(t['echo']), a if a in art else '']
           for a, t in ((a, tot[a]) for a in order)])
    # the plain table: what the dump puts on a nick against Main alone (no sublabels' file), the largest gap first
    plain = sorted((a for a in order if tot[a]['p'] or tot[a]['main']), key=lambda a: tot[a]['main'] - tot[a]['p'])
    write('дамп_минус_main.csv', ['Ник', 'Нашли в дампе (его доля)', 'из них по ISRC', 'В Main брутто', 'Main взял с артиста', 'Дамп − Main'],
          [[name(a), f2(tot[a]['p']), f2(tot[a]['isrc']), f2(tot[a]['main']), f2(tot[a]['charged']), f2(tot[a]['p'] - tot[a]['main'])]
           for a in plain]
          + [['ИТОГО'] + [f2(sum(tot[a][k] for a in plain)) for k in ('p', 'isrc', 'main', 'charged')]
             + [f2(sum(tot[a]['p'] - tot[a]['main'] for a in plain))]])
    # what is missing in Main: the nicks whose promo is above Main + the sublabels' «к внесению» over the window
    under = sorted((a for a in order if tot[a]['p'] > tot[a]['g']), key=lambda a: tot[a]['g'] - tot[a]['p'])
    write('не_внесено_в_main.csv',
          ['Ник', 'Не внесено (промо − Main − саблейблы)', 'Из них даже по одним ISRC', 'Промо 0to8', 'Main брутто',
           'Саблейблы к внесению', 'Вывод', 'Саблейбл'] + ['%s разница' % mo for mo in months],
          [[name(a), f2(tot[a]['p'] - tot[a]['g']), f2(max(Z, tot[a]['isrc'] - tot[a]['g'])), f2(tot[a]['p']), f2(tot[a]['main']),
            f2(tot[a]['sub']), verdict(tot[a]['p'], tot[a]['g']), ', '.join(sorted(sub_label.get(a, ())))]
           + [f2(P(a, mo) - G(a, mo)) if (P(a, mo) or G(a, mo)) else '' for mo in months] for a in under])
    body = []
    for a in order:
        row = [name(a)]
        for mo in months:
            row += [f2(P(a, mo)), f2(G(a, mo)), f2(P(a, mo) - G(a, mo))]
        body.append(row + [f2(tot[a]['p']), f2(tot[a]['g']), f2(tot[a]['p'] - tot[a]['g'])])
    row = ['ВСЕГО']
    for mo in months:
        p_, g_ = sum(P(a, mo) for a in nicks), sum(G(a, mo) for a in nicks)
        row += [f2(p_), f2(g_), f2(p_ - g_)]
    tp, tg = sum(tot[a]['p'] for a in nicks), sum(tot[a]['g'] for a in nicks)
    body.append(row + [f2(tp), f2(tg), f2(tp - tg)])
    write('сводная_ник_x_месяц.csv', ['Ник'] + ['%s %s' % (mo, k) for mo in months for k in ('промо', 'Main+саб', 'разница')]
          + ['ИТОГО промо', 'ИТОГО Main+саб', 'ИТОГО разница'], body)
    write('ник_месяц_подробно.csv', ['Ник', 'Месяц ролика', 'Месяц в Main', 'Промо 0to8', 'по ISRC', 'по названию', 'догадки',
                                    'Main брутто', 'Саблейблы к внесению', 'Main + саблейблы', 'Разница', 'Вывод', 'Main взято', 'Промо Echo8'],
          [[name(a), mo, shift(mo, 1), f2(P(a, mo)), f2(P(a, mo, 'isrc')), f2(P(a, mo, 'title')), f2(P(a, mo, 'fuzzy') + P(a, mo, 'guess')),
            f2(M(a, mo)), f2(SB(a, mo)), f2(G(a, mo)), f2(P(a, mo) - G(a, mo)), verdict(P(a, mo), G(a, mo)), f2(MC(a, mo)), f2(E(a, mo))]
           for a in order for mo in months if P(a, mo) or G(a, mo) or E(a, mo)])
    methods = sorted({k for d in stat.values() for k in d if k != 'all'})
    write('по_месяцам_способы.csv', ['Тенант', 'Месяц ролика', 'Все ролики'] + methods + ['Main брутто (след. месяц)', 'Саблейблы к внесению'],
          [[t, mo, f2(stat[(t, mo)]['all'])] + [f2(stat[(t, mo)][k]) for k in methods]
           + ([f2(sum(v[0] for (a, m2), v in main_.items() if m2 == mo)), f2(sum(v for (a, m2), v in sub.items() if m2 == mo))]
              if t == '0to8' else ['', ''])
           for t in sorted({k[0] for k in stat}) for mo in months if (t, mo) in stat])
    write('нечёткие.csv', ['Артист в ролике', 'Трек в ролике', 'ISRC (куда)', 'Трек в каталоге', 'Похожесть', 'Роликов', 'Сумма', 'Месяцы'],
          [[a, t, i, f[4], f[3], f[0], f2(f[1]), ','.join(sorted(f[2]))]
           for (a, t, i), f in sorted(fuzzy.items(), key=lambda kv: -kv[1][1])])
    write('не_сопоставлено.csv', ['Причина', 'Артист в ролике', 'Трек в ролике', 'ISRC', 'Роликов', 'Сумма', 'Месяцы'],
          [[k[0], k[1], k[2], u[3] or '', u[0], f2(u[1]), ','.join(sorted(u[2]))]
           for k, u in sorted(unres.items(), key=lambda kv: -kv[1][1])])
    write('ролики_по_никам.csv', ['id', 'Месяц', 'Тенант', 'ISRC', 'Как найдено', 'Ник', 'Ставка', 'Часть ника'],
          [list(x) for x in rows_alloc])
    write('ролики_все.csv', ['id', 'Месяц', 'Тенант', 'ISRC', 'Как найдено', 'Трек в ролике', 'Артист в ролике', 'Ссылка',
                             'unavailable', 'Ставка'], [list(x) for x in rows_all])

    T = collections.defaultdict(D)
    for (t, _), d in stat.items():
        for k, v in d.items():
            T[(t, k)] += v
    S = {'источник': src, 'снято': data.get('fetchedAt'), 'окно_роликов': [W0, W1], 'main': arg('main'), 'саблейблы': arg('sublabels'),
         'пропущено': dict(skipped), 'недоступные_ролики_в_суммах': f2(unavailable),
         'по_тенанту_и_способу': {'%s %s' % k: f2(v) for k, v in sorted(T.items()) if v},
         'промо_0to8_на_никах': f2(tp), 'main_брутто': f2(sum(tot[a]['main'] for a in nicks)),
         'саблейблы_к_внесению': f2(sum(tot[a]['sub'] for a in nicks)), 'main_плюс_саблейблы': f2(tg),
         'main_взято': f2(sum(tot[a]['charged'] for a in nicks)),
         'ников': {'всего': len(nicks), **collections.Counter(verdict(tot[a]['p'], tot[a]['g']) or 'только Echo8' for a in nicks)},
         'файлы': out}
    json.dump(S, open(os.path.join(out, 'summary.json'), 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
    print(json.dumps(S, indent=1, ensure_ascii=False))


main()
