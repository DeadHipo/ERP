"""D-295: which pseudonym a nickname of Main means when the registry has several records (or another spelling) of it.

Reads `<out>/base.json` of `main-by-nick.ts` and a dump of the live pseudonyms (`id|pseudonym|norm|owner_id` per line),
writes `<MVP_LOAD_DIR>/main/nick_overrides.json`: nickname -> { artistId, why }. A nickname is resolved only when the
choice is forced: exactly one record with this name has an owner, or exactly one has money or operations in the ERP.
Everything else stays unresolved and is listed. Stdlib only, read-only on the stores.

    python3 -I packages/backend/scripts/reconcile/nick_overrides.py <out dir> <artists.txt> <overrides.json>
"""
import collections, json, re, sys, unicodedata
from decimal import Decimal as D

out_dir, artists_file, target = sys.argv[1:4]
norm = lambda s: re.sub(r'[^\w]+', ' ', unicodedata.normalize('NFKC', s).lower().replace('_', ' '), flags=re.U).strip()
squash = lambda s: re.sub(r'[\W_]+', '', unicodedata.normalize('NFKC', s).lower(), flags=re.U)
base = json.load(open(out_dir + '/base.json', encoding='utf-8'))
by_key = {l['key']: l for l in base}
by_name = collections.defaultdict(list)
for line in open(artists_file, encoding='utf-8').read().splitlines():
    i, p, _, o = line.split('|')
    by_name[squash(p)].append((i, p, o))
money = lambda e: sum(abs(D(e['erp'][k])) for k in ('masterB', 'masterC', 'publishingB', 'publishingC')) if e else D(0)


def fit(main_entry, erp_entry):
    """How far the months of Main are from the months of an ERP record: sum |main - erp| / sum main (0 = the same)."""
    if not erp_entry:
        return None
    m = {x['month']: D(x['main']) for x in main_entry['months']}
    e = {x['month']: D(x['erpB']) + D(x['erpC']) for x in erp_entry['months']}
    total = sum(abs(v) for v in m.values())
    if total < 1:
        return None
    return float(sum(abs(m.get(k, D(0)) - e.get(k, D(0))) for k in set(m) | set(e)) / total)


overrides, left = {}, []
for l in base:
    if l['nicknameStatus'] == 'matched':
        continue
    nick = l['nicknames'][0]
    cands = by_name.get(squash(nick), [])
    owned = [c for c in cands if c[2]]
    rich = [c for c in cands if money(by_key.get(c[0])) > 0]
    fits = sorted((f, c) for c in cands for f in [fit(l, by_key.get(c[0]))] if f is not None)
    if fits and fits[0][0] <= 0.35 and (len(fits) == 1 or fits[1][0] > 0.7):
        overrides[nick] = {'artistId': fits[0][1][0], 'why': 'the record with this name whose months of royalties fit Main (%.0f %% off)' % (fits[0][0] * 100)}
    elif len(cands) == 1:
        overrides[nick] = {'artistId': cands[0][0], 'why': 'the one record with this name (another spelling)'}
    elif len(rich) == 1:
        overrides[nick] = {'artistId': rich[0][0], 'why': 'the one record with this name that has money in the book'}
    elif len(owned) == 1:
        overrides[nick] = {'artistId': owned[0][0], 'why': 'the one record with this name that has an owner'}
    else:
        left.append((nick, len(cands)))
json.dump(overrides, open(target, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print(len(overrides), 'resolved;', len(left), 'left:', ', '.join(f'{n} ({c})' for n, c in left))
