"""D-296: the ASCAP money of group «Б» of the owner's list of 2026-11-06, per artist and statement.

The list names an amount per artist; the split by statement is the old ERP's accrual of the same money (`erp.db`,
table accrual, source `ascap:<type>/<file>.csv`), the way the credits of the pseudonym 2KE were made. The statement's
date, type and cabinet number come from the archive of 2026-11-20 (its files are byte-equal to the pack's).
Per artist: the statements with their amounts rounded to cents, the cents of rounding and any negative statement
folded into the largest one, so that the credits are positive and sum to the amount of the list.
Stdlib only, read-only.

    python3 -I packages/backend/scripts/ascap/group_b.py <list.csv> <pack csv dir> <archive.zip> <erp.db> <out.json>
"""
import csv, hashlib, json, os, re, sqlite3, sys, zipfile
from decimal import Decimal as D, ROUND_HALF_UP

list_csv, pack_dir, archive, erp_db, out_file = sys.argv[1:6]
cents = lambda x: x.quantize(D('0.01'), rounding=ROUND_HALF_UP)

# the statements: pack file -> date, type, cabinet number (by the bytes)
by_hash = {}
z = zipfile.ZipFile(archive)
for info in z.infolist():
    try:
        name = info.filename.encode('cp437').decode('utf-8')
    except Exception:
        name = info.filename
    m = re.search(r'/(\d{4}-\d{2}-\d{2})_(Domestic|International)_(\d+)\.csv$', name)
    if m:
        by_hash[hashlib.sha256(z.read(info)).hexdigest()] = {'date': m.group(1), 'type': m.group(2), 'number': m.group(3)}
statements = {}
for kind in ('Domestic', 'International'):
    for f in sorted(os.listdir(os.path.join(pack_dir, kind))):
        h = hashlib.sha256(open(os.path.join(pack_dir, kind, f), 'rb').read()).hexdigest()
        if h in by_hash:
            statements[f'ascap:{kind}/{f}'] = by_hash[h]

db = sqlite3.connect(f'file:{erp_db}?mode=ro', uri=True)
rows = list(csv.DictReader(open(list_csv, encoding='utf-8-sig'), delimiter=';'))
out = []
for r in rows:
    if not r['группа'].startswith('Б'):
        continue
    artist = r['артист']
    amount = D(r['сумма к добавлению $'].replace(',', '.').replace(' ', ''))
    note = r['пометка']
    item = {'artist': artist, 'amount': str(amount), 'note': note, 'credits': [], 'problem': None}
    parties = [p for (p,) in db.execute('select id from party where name = ?', (artist,))]
    if len(parties) != 1:
        item['problem'] = f'the old ERP has {len(parties)} parties with this name'
        out.append(item)
        continue
    by_source = [(s, D(str(a))) for s, a in db.execute("select source, sum(amount) from accrual where party_id = ? and source like 'ascap:%' group by 1 order by 1", (parties[0],))]
    total = sum((a for _, a in by_source), D(0))
    if abs(total - amount) > D('0.02'):
        item['problem'] = f'the old ERP accrued {cents(total)} of ASCAP to this artist, the list says {amount}'
        out.append(item)
        continue
    if note:
        item['problem'] = f'the list carries a condition: {note}'
        out.append(item)
        continue
    unknown = [s for s, _ in by_source if s not in statements]
    if unknown:
        item['problem'] = 'a statement of the old ERP is not in the archive: ' + ', '.join(unknown)
        out.append(item)
        continue
    parts = [{'source': s, **statements[s], 'amount': cents(a)} for s, a in by_source]
    positive = [p for p in parts if p['amount'] > 0]
    if amount <= 0 or not positive:
        item['problem'] = 'nothing positive to credit'
        out.append(item)
        continue
    # the cents of rounding and the negative or zero statements go to the largest statement
    largest = max(positive, key=lambda p: p['amount'])
    largest['amount'] += amount - sum(p['amount'] for p in positive)
    folded = [p for p in parts if p['amount'] <= 0 and p is not largest]
    if largest['amount'] <= 0:
        item['problem'] = 'the negative statements outweigh the largest one'
        out.append(item)
        continue
    item['credits'] = [{'date': p['date'], 'type': p['type'], 'number': p['number'], 'amount': str(p['amount'])} for p in positive]
    item['folded'] = [{'date': p['date'], 'type': p['type'], 'number': p['number'], 'amount': str(p['amount'])} for p in folded if p['amount'] != 0]
    out.append(item)
json.dump(out, open(out_file, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
ok = [o for o in out if not o['problem']]
print(f"statements matched to the archive: {len(statements)}; group Б: {len(out)} artists, {sum(D(o['amount']) for o in out)}")
print(f"to credit: {len(ok)} artists, {sum(D(o['amount']) for o in ok)}, {sum(len(o['credits']) for o in ok)} credits; with a problem: {len(out) - len(ok)}, {sum(D(o['amount']) for o in out if o['problem'])}")
for o in out:
    if o['problem']:
        print('  ', o['artist'], o['amount'], '|', o['problem'][:120])
