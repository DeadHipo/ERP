"""D-295: the final files of the reconciliation with Main (stage 6 of the spec).

Reads, in `<out>`: `base-before.json` (the table before the fixes), `base.json` and `causes.json` (now, by rule),
`agents/result.json`, `agents/result-pass2.json` and `agents/result-pass3.json` (the investigators' findings for the first 100 pseudonyms),
`agents/fixes.json` (their proposed fixes with the independent verdicts), `fixes_applied.json`.
Writes: `summary.md`, `fixed.csv`, `review_splits.csv`, `review_other.csv`, `unexplained.csv`, `causes_final.json`.
A pseudonym investigated by an agent takes the agent's causes (the second pass over the first), every other one the
causes by rule. Pseudonyms and ids only. Stdlib only.

    python3 -I packages/backend/scripts/reconcile/finalize.py <out dir>
"""
import collections, csv, json, os, re, sys
from decimal import Decimal as D

out = sys.argv[1]
T = D(1)
load = lambda name, default=None: json.load(open(os.path.join(out, name), encoding='utf-8')) if os.path.exists(os.path.join(out, name)) else default


def num(x):
    m = re.search(r'-?\d[\d,]*\.?\d*', str(x).replace(' ', '').replace('−', '-'))
    return D(m.group(0).replace(',', '')) if m else D(0)


before = load('base-before.json')
base = load('base.json')
causes = load('causes.json')
pass1 = {p['pseudonym']: p for p in (load('agents/result.json', {'pseudonyms': []})['pseudonyms'])}
pass2 = {p['pseudonym']: p for p in (load('agents/result-pass2.json', {'pseudonyms': []})['pseudonyms'])}
# a third, targeted pass over what two passes left unexplained takes the place of the second for its pseudonyms
pass2.update({p['pseudonym']: p for p in (load('agents/result-pass3.json', {'pseudonyms': []})['pseudonyms'])})
fixes = load('agents/fixes.json', [])
applied = load('fixes_applied.json', [])
SPLIT_CAUSES = {'master_split_percent', 'master_split_period', 'master_split_participant', 'master_no_split', 'master_unconfirmed', 'master_base_differs', 'music_video_rule'}
CODES = SPLIT_CAUSES | {
    'nick_unmatched', 'operation_missing', 'operation_wrong_nick', 'operation_other_book', 'operation_wrong_amount_or_date', 'publishing_no_split',
    'publishing_wrong_nick', 'ascap_area', 'ascap_missing', 'label_unmapped', 'report_missing', 'main_row_suspect', 'publishing_not_posted', 'ads_differs',
    'rounding', 'timing', 'unexplained',
}

over = sorted((c for c in causes if c['over']), key=lambda c: -D(c['absTotal']))
top = {c['key'] for c in over[:100]}
final, review_splits, review_other, unexplained = [], [], [], []
for c in over:
    name = c['pseudonym'] or ' / '.join(c['nicknames'])
    agent = pass2.get(name) or pass1.get(name)
    source = 'agent, pass 2' if name in pass2 else 'agent' if name in pass1 else 'rule'
    comps = []
    if agent:
        for x in agent['components']:
            cause = x['cause'] if x['cause'] in CODES else 'unexplained'
            comps.append({'component': x['component'], 'cause': cause, 'amount': str(num(x['amountUsd'])), 'evidence': x['evidence']})
        left = num(agent.get('unexplainedUsd', '0'))
        if abs(left) > T and not any(x['cause'] == 'unexplained' for x in comps):
            comps.append({'component': 'royalties', 'cause': 'unexplained', 'amount': str(left), 'evidence': agent.get('tried', '')})
        for r in agent.get('review', []):
            row = {'pseudonym': name, 'cause': r['cause'], 'isrcs': r['isrcs'], 'months': r['months'], 'share_erp': r['shareErp'], 'share_main': r['shareMain'], 'amount': str(num(r['amountUsd'])), 'note': r['note'], 'source': source}
            (review_splits if r['cause'] in SPLIT_CAUSES else review_other).append(row)
    else:
        for x in c['components']:
            comps.append({'component': x['component'], 'cause': x['cause'], 'amount': x['amount'], 'evidence': x.get('evidence', '')})
            if x['cause'] in SPLIT_CAUSES:
                for m in x.get('months', []):
                    review_splits.append({'pseudonym': name, 'cause': x['cause'], 'isrcs': 'the ISRCs of the pseudonym in the month', 'months': m['month'], 'share_erp': m.get('shareErp') or 'n/a', 'share_main': m.get('shareMain') or 'n/a', 'amount': str((D(m['erp']) - D(m['main'])).quantize(D('0.01'))), 'note': f"Main {m['main']}, ERP {D(m['erp']):.2f} (waiting {m['waiting']}), net of the units {m.get('net')}", 'source': source})
            elif x['cause'] not in ('rounding',):
                review_other.append({'pseudonym': name, 'cause': x['cause'], 'isrcs': '', 'months': '', 'share_erp': '', 'share_main': '', 'amount': x['amount'], 'note': x.get('evidence', ''), 'source': source})
    comps = [x for x in comps if abs(D(x['amount'])) > 0 or x['cause'] != 'rounding'] or [{'component': 'all', 'cause': 'rounding', 'amount': c['total'], 'evidence': ''}]
    primary = max(comps, key=lambda x: abs(D(x['amount'])))['cause']
    for x in comps:
        if x['cause'] == 'unexplained' and abs(D(x['amount'])) > T:
            unexplained.append({'pseudonym': name, 'in_top_100': c['key'] in top, 'amount': x['amount'], 'component': x['component'], 'what_was_tried': x['evidence'], 'source': source})
    final.append({'key': c['key'], 'pseudonym': name, 'inTop100': c['key'] in top, 'total': c['total'], 'absTotal': c['absTotal'], 'primary': primary, 'source': source, 'components': comps})

# the fixes the investigators proposed and that were not applied go to the review list
for f in fixes:
    review_other.append({'pseudonym': f['pseudonym'], 'cause': f"proposed fix: {f['type']} ({f['confidence']}, check: {f['verdict']})", 'isrcs': '', 'months': '', 'share_erp': '', 'share_main': '', 'amount': str(num(f['expectedEffectUsd'])), 'note': f"{f['what']} | ids: {f['ids']}", 'source': 'agent'})


def write(name, rows, cols):
    with open(os.path.join(out, name), 'w', newline='', encoding='utf-8') as fh:
        w = csv.DictWriter(fh, fieldnames=cols, delimiter=';')
        w.writeheader()
        for r in rows:
            w.writerow({k: r.get(k, '') for k in cols})


cols = ['pseudonym', 'cause', 'isrcs', 'months', 'share_erp', 'share_main', 'amount', 'note', 'source']
review_splits.sort(key=lambda r: -abs(D(r['amount'])))
review_other.sort(key=lambda r: -abs(D(r['amount'])))
write('review_splits.csv', review_splits, cols)
write('review_other.csv', review_other, cols)
write('unexplained.csv', unexplained, ['pseudonym', 'in_top_100', 'amount', 'component', 'what_was_tried', 'source'])
write('fixed.csv', applied, ['type', 'cause', 'what', 'count'])
json.dump(final, open(os.path.join(out, 'causes_final.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)


def stats(lines):
    s = lambda k: sum(abs(D(l['diff'][k])) for l in lines)
    return {'rows': len(lines), 'over': len([l for l in lines if abs(D(l['diff']['total'])) > T or D(l['absTotal']) > T]), 'net': len([l for l in lines if abs(D(l['diff']['total'])) > T]), 'total': s('total'), 'royalties': s('royalties'), 'publishing': s('publishing'), 'expense': s('expense'), 'ads': s('ads')}


b, a = stats(before), stats(base)
by = collections.defaultdict(lambda: [0, D(0)])
for f in final:
    for x in f['components']:
        by[x['cause']][0] += 1
        by[x['cause']][1] += abs(D(x['amount']))
top_un = [u for u in unexplained if u['in_top_100']]
md = ['# Сверка ников с Main 24.11.2026: итог', '', 'Собрано `finalize.py`. Знак разницы: ERP минус Main. Сравнивается книга 0to8.', '',
      '| | До исправлений | После |', '|---|---|---|',
      f"| Строк (ники ERP и ники Main) | {b['rows']} | {a['rows']} |",
      f"| Ников с расхождением больше $1 хотя бы в одной составляющей | {b['over']} | {a['over']} |",
      f"| Ников с итоговым расхождением больше $1 | {b['net']} | {a['net']} |",
      f"| Σ итоговых расхождений | {b['total']:.2f} | {a['total']:.2f} |",
      f"| Σ по мастеру | {b['royalties']:.2f} | {a['royalties']:.2f} |",
      f"| Σ по паблишингу | {b['publishing']:.2f} | {a['publishing']:.2f} |",
      f"| Σ по расходам | {b['expense']:.2f} | {a['expense']:.2f} |",
      f"| Σ по рекламе | {b['ads']:.2f} | {a['ads']:.2f} |", '',
      f"Ников с причиной: {len(final)} из {a['over']}. Разобрано агентами: {len([f for f in final if f['source'] != 'rule'])}, правилами: {len([f for f in final if f['source'] == 'rule'])}.",
      f"Неразобранные остатки больше $1: {len(unexplained)} (в первой сотне: {len(top_un)}, на сумму {sum(abs(D(u['amount'])) for u in top_un):.2f}).", '',
      '## Причины', '', '| Причина | Составляющих | Σ по модулю |', '|---|---|---|']
for k, v in sorted(by.items(), key=lambda x: -x[1][1]):
    md.append(f'| `{k}` | {v[0]} | {v[1]:.2f} |')
md += ['', '## Применённые исправления', '', '| Что | Сколько |', '|---|---|']
for f in applied:
    md.append(f"| {f['what']} | {f['count']} |")
md += ['', '## Файлы', '', f'- `review_splits.csv` — на проверку сплитов: {len(review_splits)} строк', f'- `review_other.csv` — прочее на проверку и предложенные, но не применённые исправления: {len(review_other)} строк', f'- `unexplained.csv` — не разобрано: {len(unexplained)} строк', '- `fixed.csv` — применённые исправления', '- `causes_final.json` — причины по каждому нику', '- `base.json`, `base-before.json` — таблица ник × составляющая сейчас и до исправлений', '']
open(os.path.join(out, 'summary.md'), 'w', encoding='utf-8').write('\n'.join(md))
print(f"final: {len(final)} pseudonyms; review_splits {len(review_splits)}, review_other {len(review_other)}, unexplained {len(unexplained)} (top 100: {len(top_un)})")
print(f"Σ|total| {b['total']:.2f} -> {a['total']:.2f}; over 1: {b['over']} -> {a['over']}")
