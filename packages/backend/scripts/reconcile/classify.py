"""D-295: the causes of the differences between the ERP and Main, by rule (stage 2 of the reconciliation).

Reads `<out>/base.json` (of `main-by-nick.ts`) and the past distribution of publishing (`v3_check.db`, table `alloc`),
writes `<out>/causes.json`: per pseudonym its components with a cause each (the codes of §3 of the spec) and the
primary cause (the largest part of the difference). Nothing is guessed about a split: a month of royalties gets the
implied shares (Main / net of the pseudonym's units, ERP / the same net) and a code, the decision is a person's.
Stdlib only, read-only.

    python3 -I packages/backend/scripts/reconcile/classify.py <out dir> <v3_check.db>
"""
import collections, json, re, sqlite3, sys, unicodedata
from decimal import Decimal as D

out_dir, alloc_db = sys.argv[1:3]
T = D(1)
squash = lambda s: re.sub(r'[\W_]+', '', unicodedata.normalize('NFKC', s).lower(), flags=re.U)
base = json.load(open(out_dir + '/base.json', encoding='utf-8'))

# the past distribution of publishing per name (what the statements accrued to an artist)
ref = collections.defaultdict(D)
for writer, amount in sqlite3.connect(f'file:{alloc_db}?mode=ro', uri=True).execute('select writer, sum(amount) from alloc where writer is not null group by 1'):
    ref[squash(writer)] += D(str(amount))

# the last month each side has royalties for anyone
erp_last = max((m['month'] for l in base for m in l['months'] if D(m['erpB']) + D(m['erpC']) > T and m['month'] != 'none'), default='')
main_last = max((m['month'] for l in base for m in l['months'] if D(m['main']) > T and m['month'] != 'none'), default='')


def pct(x, net):
    return None if net <= 0 else str((x / net * 100).quantize(D('0.01')))


def royalties(l):
    """One cause per month of royalties, summed by cause."""
    by = collections.defaultdict(lambda: {'amount': D(0), 'months': []})
    has_erp = any(D(m['erpB']) + D(m['erpC']) > T for m in l['months']) or D(l['erp']['masterB']) + D(l['erp']['masterC']) > T
    for m in l['months']:
        main, b, c, net, d = D(m['main']), D(m['erpB']), D(m['erpC']), D(m.get('net', '0')), D(m['diff'])
        erp = b + c
        if abs(d) <= T:
            continue
        if m['month'] == 'none':
            cause = 'main_row_suspect'  # a row of Main without a report month
        elif main > T and erp <= T:
            if erp_last and m['month'] > erp_last:
                cause = 'report_missing'
            else:
                cause = 'master_split_participant' if has_erp else 'master_no_split'
        elif erp > T and main <= T:
            if main_last and m['month'] > main_last:
                cause = 'timing'
            elif b <= T:
                cause = 'master_unconfirmed'
            else:
                cause = 'master_split_participant'
        elif main != 0 and D('0.965') <= erp / main <= D('1.035'):
            cause = 'master_base_differs'
        elif (main < 0) != (erp < 0):
            cause = 'main_row_suspect'
        else:
            cause = 'master_split_percent'
        e = by[cause]
        e['amount'] += d
        e['months'].append({'month': m['month'], 'main': m['main'], 'erp': str(erp), 'waiting': m['erpC'], 'net': m.get('net'), 'shareMain': pct(main, net), 'shareErp': pct(erp, net)})
    return by


def publishing(l):
    """The parts of the publishing difference: against the past distribution first, then against what Main posted."""
    d = D(l['diff']['publishing'])
    if abs(d) <= T:
        return []
    names = {squash(x) for x in ([l['pseudonym']] if l['pseudonym'] else []) + l['nicknames']}
    accrued = sum((ref.get(n, D(0)) for n in names), D(0))
    erp = D(l['erp']['publishingB']) + D(l['erp']['publishingC'])
    credits = D(l['erp']['credits'])
    main = D(l['main']['publishing'])
    ev = f"ERP {erp:.2f} + ASCAP credits {credits:.2f}; the past distribution accrued {accrued:.2f}; Main posted {main:.2f}"
    parts = []
    gap = erp - accrued  # the ERP against the past distribution
    if gap < -T:
        parts.append(('publishing_no_split', gap, ev + ': the ERP has less than the past distribution gave the pseudonym'))
    elif gap > T:
        parts.append(('publishing_wrong_nick', gap, ev + ': the ERP gives the pseudonym more than the past distribution did'))
    else:
        gap = D(0)
    rest = d - gap  # the past distribution + ASCAP against what Main posted
    if rest > T:
        parts.append(('publishing_not_posted', rest, ev + ': Main posted less than the statements accrued (it posts publishing in parts)'))
    elif rest < -T:
        parts.append(('ascap_missing', rest, ev + ': Main posted more than the statements accrued and the ERP credits (ASCAP or a tail without a row in the ERP)'))
    return parts


def expense(l):
    d = D(l['diff']['expense'])
    if abs(d) <= T:
        return []
    rows = l['expenseNotLoaded']
    other = D(l['erp'].get('otherBook', '0'))
    if rows:
        why = collections.Counter(r['why'].split(':')[0] for r in rows)
        return [('operation_missing', d, 'rows of Main not loaded: ' + ', '.join(f"{k} × {v}" for k, v in why.most_common()) + '; rows ' + ', '.join(str(r['rowNo']) for r in rows[:12]))]
    if other != 0:
        return [('operation_other_book', d, f"the operations of the pseudonym loaded from Main sit in the book of another label ({other:.2f}); Main is the workbook of 0to8")]
    if D(l['erp']['buyouts']) > 0:
        return [('operation_wrong_amount_or_date', d, f"the buyout of the registry ({l['erp']['buyouts']}) is not a row of Main for this pseudonym")]
    return [('operation_wrong_nick', d, f"Main expense loaded {l['main']['expenseLoaded']}, ERP operations of the pseudonym: payouts {l['erp']['payouts']}, advances {l['erp']['advances']}, deductions {l['erp']['deductions']}")]


out = []
for l in base:
    comps = []
    unmatched = l['nicknameStatus'] != 'matched'
    for cause, e in royalties(l).items():
        comps.append({'component': 'royalties', 'cause': 'nick_unmatched' if unmatched else cause, 'amount': str(e['amount'].quantize(D('0.01'))), 'months': e['months']})
    for name, f in (('publishing', publishing), ('expense', expense)):
        for r in f(l):
            comps.append({'component': name, 'cause': 'nick_unmatched' if unmatched else r[0], 'amount': str(r[1].quantize(D('0.01'))), 'evidence': r[2]})
    d_ads = D(l['diff']['ads'])
    if abs(d_ads) > T:
        comps.append({'component': 'ads', 'cause': 'nick_unmatched' if unmatched else 'ads_differs', 'amount': str(d_ads), 'evidence': f"Main Σ Ads (posted) {l['main']['ads']}, ERP charged {l['erp']['ads']}"})
    if not l['nicknames'] and comps:
        for c in comps:
            c['note'] = 'Main has no row for this pseudonym'
    total = D(l['diff']['total'])
    over = abs(total) > T or D(l['absTotal']) > T
    if over and not comps:
        comps.append({'component': 'all', 'cause': 'rounding', 'amount': str(total), 'evidence': 'every month and component is within 1'})
    primary = max(comps, key=lambda c: abs(D(c['amount'])))['cause'] if comps else None
    out.append({
        'key': l['key'], 'artistId': l['artistId'], 'pseudonym': l['pseudonym'], 'nicknames': l['nicknames'], 'nicknameStatus': l['nicknameStatus'],
        'total': l['diff']['total'], 'absTotal': l['absTotal'], 'over': over, 'primary': primary, 'components': comps,
        'mainBalance': l['main']['financeBalance'], 'erpPosition': l['erp']['position'],
    })
json.dump(out, open(out_dir + '/causes.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
over = [o for o in out if o['over']]
by = collections.defaultdict(lambda: [0, D(0)])
for o in over:
    for c in o['components']:
        by[c['cause']][0] += 1
        by[c['cause']][1] += abs(D(c['amount']))
print(f"pseudonyms with a difference above 1: {len(over)}; without a cause: {len([o for o in over if not o['primary']])}")
for k, v in sorted(by.items(), key=lambda x: -x[1][1]):
    print(f"  {k:32} {v[0]:5} {v[1]:14.2f}")
