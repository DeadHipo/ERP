"""D-296: who the songs registered on the label's registrar belong to (the songs of publishing v2 without a split).

For every song of the list (`registrar.json` of `unassigned-publishing.ts`, the owner with the most songs) one decision:
- `label`: the past distribution (`v3_check.db`, table alloc) gave the whole song to the label with a reason (a
  bought-out or outside writer): a split version without rows;
- `split`: the pseudonyms and their shares of the song, from the ASCAP works catalogue (the CA writers of the work, the
  registrar's own names never counted; a legal name is turned into a pseudonym by the sheet «PRO  IMRO» of Main) or
  from the table of splits (the artists of the title and their rates; share = rate / Σ rates × 100);
- `review`: no source, a title that leads to different artists, a name the registry does not know or knows twice.
Only these two sources decide an artist (the owner's rule): the master splits of the ERP are never read.
Stdlib only, read-only. Legal names stay in memory: the output carries pseudonyms and ids.

    python3 -I packages/backend/scripts/pubv2/registrar_songs.py <registrar.json> <artists.txt> <v3_check.db> \
        <WorksCatalog.csv> <splits.xlsx> <Main.xlsx> [<nick_overrides.json>] <out.json>
"""
import collections, csv, json, os, re, sqlite3, sys, unicodedata
from decimal import Decimal as D

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mvp'))
import xl

args = sys.argv[1:]
reg_file, artists_file, alloc_db, works_csv, splits_xlsx, main_xlsx = args[:6]
overrides_file = args[6] if len(args) == 8 else None
out_file = args[-1]

BROKEN = (('√ß', 'ç'), ('√á', 'Ç'), ('√∫', 'ú'), ('√£', 'ã'), ('√©', 'é'), ('√≥', 'ó'), ('√°', 'á'), ('√≠', 'í'), ('√µ', 'õ'), ('√™', 'ê'), ('√¢', 'â'), ('√±', 'ñ'), ('√º', 'ü'), ('√¥', 'ô'))


def plain(s):
    for bad, good in BROKEN:
        s = s.replace(bad, good)
    s = unicodedata.normalize('NFKD', s)
    return ''.join(c for c in s if not unicodedata.combining(c)).lower()


def title_key(s):
    return re.sub(r'[^\w]+', ' ', plain(s).replace('_', ' '), flags=re.U).strip()


def base_title(s):
    """A title without its version: `Song (Slowed)`, `Song - Sped Up` are one song."""
    return title_key(re.sub(r'\s-\s.*$', ' ', re.sub(r'[(\[].*?[)\]]', ' ', s)))


squash = lambda s: re.sub(r'[\W_]+', '', plain(s), flags=re.U)
name_tokens = lambda s: frozenset(t for t in re.split(r'[^\w]+', plain(s), flags=re.U) if t)

# ---- the registry: a pseudonym by its squashed name; an owner who is a person
overrides = json.load(open(overrides_file, encoding='utf-8')) if overrides_file else {}
by_name = collections.defaultdict(list)
for line in open(artists_file, encoding='utf-8').read().splitlines():
    i, p, owner, kind = line.split('|')
    by_name[squash(p)].append({'id': i, 'pseudonym': p, 'owner': owner, 'kind': kind})


def nick(name):
    """A pseudonym of the registry for a name of a source, or the reason it cannot be one."""
    if name in overrides:
        hit = [a for group in by_name.values() for a in group if a['id'] == overrides[name]['artistId']]
        if hit:
            return hit[0], None
    group = by_name.get(squash(name), [])
    if not group:
        return None, f'the registry has no pseudonym «{name}»'
    if len(group) > 1:
        return None, f'the registry has «{name}» {len(group)} times'
    a = group[0]
    if not a['owner']:
        return None, f'the pseudonym «{name}» has no owner'
    if a['kind'] != 'person':
        return None, f'the owner of «{name}» is a label'
    return a, None


# ---- the past distribution
alloc = collections.defaultdict(lambda: {'src': set(), 'writers': set(), 'notes': set()})
for q, title, ntitle, net, source, label, writer, amount, notes in sqlite3.connect(f'file:{alloc_db}?mode=ro', uri=True).execute('select * from alloc'):
    a = alloc[title_key(title)]
    if source:
        a['src'].add(source)
    if writer:
        a['writers'].add(writer)
    if notes:
        a['notes'].add(notes)

# ---- Main, sheet «PRO  IMRO»: legal name -> pseudonym; the registrar's own people have the label's mail
wb = xl.load(main_xlsx)
legal = {}
team = set()
for i, r in enumerate(xl.rows(wb['PRO  IMRO'])):
    if i == 0 or not r or not r[0] or len(r) < 2 or not r[1]:
        continue
    artist, name, mail = str(r[0]).strip(), str(r[1]).strip(), str(r[2] or '') if len(r) > 2 else ''
    if mail.lower().endswith('@0to8.us'):
        team.add(name_tokens(name))
    else:
        legal[name_tokens(name)] = artist

# ---- the ASCAP works catalogue: title -> CA writers with their Own%
works = collections.defaultdict(lambda: collections.defaultdict(D))
with open(works_csv, encoding='utf-8-sig', newline='') as fh:
    for r in csv.DictReader(fh):
        if (r.get('Role') or '').strip() != 'CA':
            continue
        own = D((r.get('Own%') or '0').replace('%', '').strip() or '0')
        if own > 0:
            works[title_key(r['Work Title'])][name_tokens(r['Interested Parties'])] += own

# ---- the table of splits: base title -> ISRC -> {artist: rate}
splits = collections.defaultdict(lambda: collections.defaultdict(dict))
sheet = next(iter(xl.load(splits_xlsx).values()))
for i, r in enumerate(xl.rows(sheet)):
    if i == 0 or not r or len(r) < 5 or not r[0] or not r[2]:
        continue
    try:
        rate = D(str(r[3]))
    except Exception:
        continue
    if rate > 0:
        splits[base_title(str(r[0]))][str(r[4])][str(r[2]).strip()] = rate

# ---- one decision per song
reg = json.load(open(reg_file, encoding='utf-8'))
out = []
for s in reg['songs']:
    money = str(D(s['B']) + D(s['C']))
    row = {'title': s['title'], 'songIds': s['songIds'], 'money': money}
    if s['split']:
        out.append({**row, 'decision': 'has_split', 'source': 'a split exists', 'reason': 'the song already has a split (the money here is of the quarters before it or of a version without rows)', 'rows': []})
        continue
    a = alloc.get(title_key(s['title']))
    if a and not a['writers'] and a['src'] & {'SPLITS_OVERRIDE', 'ASCAP', 'BOUGHT_OUT_TRACK'}:
        why = '; '.join(sorted(a['notes'])) or 'no controlled writer'
        out.append({**row, 'decision': 'label', 'source': 'the past distribution (' + '+'.join(sorted(a['src'])) + ')', 'reason': f'the whole song went to the label: {why}', 'rows': []})
        continue
    # a version of a song the past distribution marks as bought out is the label's too
    orig = alloc.get(base_title(s['title']))
    if orig and 'BOUGHT_OUT_TRACK' in orig['src']:
        out.append({**row, 'decision': 'label', 'source': 'the past distribution (BOUGHT_OUT_TRACK)', 'reason': 'a version of a bought-out song: the whole song is the label\'s', 'rows': []})
        continue
    # the ASCAP catalogue: the CA writers that are ours, when the registrar's people are not among them
    ca = works.get(title_key(s['title']))
    if ca and not any(t in team for t in ca):
        ours = {legal[t]: own for t, own in ca.items() if t in legal}
        if ours:
            rows, problems = [], []
            total = sum(ours.values())
            for name, own in ours.items():
                artist, problem = nick(name)
                if problem:
                    problems.append(problem)
                else:
                    rows.append({'artistId': artist['id'], 'pseudonym': artist['pseudonym'], 'share': str((own / total * 100).quantize(D('0.0001')))})
            if problems:
                out.append({**row, 'decision': 'review', 'source': 'the ASCAP catalogue', 'reason': '; '.join(problems), 'rows': rows})
            else:
                out.append({**row, 'decision': 'split', 'source': 'the ASCAP catalogue', 'reason': f'{len(ca)} CA writers, {len(ours)} of them ours by the sheet PRO IMRO', 'rows': rows})
            continue
    # the table of splits: every ISRC of the title must name the same artists at the same rates
    by_isrc = splits.get(base_title(s['title']))
    if by_isrc:
        variants = {tuple(sorted((squash(n), str(r)) for n, r in v.items())) for v in by_isrc.values()}
        artists = {tuple(sorted(squash(n) for n in v)) for v in by_isrc.values()}
        if len(artists) > 1:
            names = sorted({n for v in by_isrc.values() for n in v})
            out.append({**row, 'decision': 'review', 'source': 'the table of splits', 'reason': f'the title leads to tracks of different artists: {", ".join(names[:8])}', 'rows': []})
            continue
        if len(variants) > 1:
            out.append({**row, 'decision': 'review', 'source': 'the table of splits', 'reason': 'the versions of the track have different rates', 'rows': []})
            continue
        one = next(iter(by_isrc.values()))
        total = sum(one.values())
        rows, problems = [], []
        for name, rate in one.items():
            artist, problem = nick(name)
            if problem:
                problems.append(problem)
            else:
                rows.append({'artistId': artist['id'], 'pseudonym': artist['pseudonym'], 'share': str((rate / total * 100).quantize(D('0.0001')))})
        if problems:
            out.append({**row, 'decision': 'review', 'source': 'the table of splits', 'reason': '; '.join(problems), 'rows': rows})
        else:
            out.append({**row, 'decision': 'split', 'source': 'the table of splits', 'reason': f'{len(by_isrc)} ISRC of the title, the same artists and rates on each', 'rows': rows})
        continue
    why = 'the ASCAP catalogue names only the registrar\'s people and the table of splits has no such title' if ca else 'neither the ASCAP catalogue nor the table of splits has the title'
    out.append({**row, 'decision': 'review', 'source': 'none', 'reason': why, 'rows': []})

json.dump(out, open(out_file, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
by = collections.defaultdict(lambda: [0, D(0)])
for o in out:
    k = o['decision'] + ' / ' + o['source']
    by[k][0] += 1
    by[k][1] += D(o['money'])
for k, v in sorted(by.items(), key=lambda x: -x[1][0]):
    print(f'{k:60} {v[0]:4} {v[1]:10.2f}')
