"""Questions of the decision form made from the overall list of the reconciliation: one per pseudonym whose
ready-to-pay difference with Main is at least <min>, so that a person says which side is right. Read-only.

  python -I from_list.py <Общий список.xlsx> <base.json> <nicks.json> <hand-written questions.src.json> <out src.json> [min=1000]

Needs openpyxl (the venv of the reconciliation). The hand-written questions come first and stay as they are; a
generated question names the hand-written ones about the same pseudonym. Catalogue sellers are left out: their buyout
is closed and is not compared with Main. Pseudonyms and row numbers only.
"""
import json, sys
from openpyxl import load_workbook

LIST, BASE, NICKS, HAND, OUT = sys.argv[1:6]
MIN = float(sys.argv[6]) if len(sys.argv) > 6 else 1000.0

rows = list(load_workbook(LIST, read_only=True).worksheets[0].iter_rows(values_only=True))
head = next(i for i, r in enumerate(rows) if r and r[0] == 'Ник')
col = {name: i for i, name in enumerate(rows[head])}
base = {r['pseudonym']: r for r in json.load(open(BASE, encoding='utf8')) if r.get('pseudonym')}
report_of = json.load(open(NICKS, encoding='utf8'))
hand = json.load(open(HAND, encoding='utf8'))
num = lambda v: float(v or 0)
ru = lambda v: f"{num(v):,.2f}".replace(',', ' ').replace('.', ',').replace('-', '−')
signed = lambda v: ('+' if num(v) > 0 else '') + ru(v)

PARTS = [('Роялти', 'роялти'), ('Паблишинг', 'паблишинг'), ('Выплаты и авансы', 'выплаты и авансы'), ('Реклама', 'реклама')]
generated = []
for r in rows[head + 1:]:
    nick, group = r[col['Ник']], str(r[col['Группа']] or '')
    diff = num(r[col['Разница к выплате']])
    if not nick or abs(diff) < MIN or 'продавц' in group or nick not in base:
        continue
    b = base[nick]
    erp, main = r[col['К выплате ERP']], r[col['К выплате Main']]
    parts = [(label, r[col[name]]) for name, label in PARTS if abs(num(r[col[name]])) >= 1]
    status = str(r[col['Статус']] or 'не разбирался')
    found = str(r[col['Что показал разбор']] or '').strip()
    related = [q['title'] for q in hand if nick in q.get('nicks', [])]
    story = [f"К выплате в ERP {ru(erp)}, в Main {ru(main)}. Разница (ERP − Main) {signed(diff)}"
             + (': ' + ', '.join(f"{label} {signed(v)}" for label, v in parts) if parts else '') + '.']
    story.append(found[:900] + ('…' if len(found) > 900 else '') if found else 'Причина разницы не разбиралась: во вкладках — месяцы, где системы расходятся, строки Main и операции ERP.')
    if related:
        story.append('Отдельные вопросы по этому артисту: ' + '; '.join(f'«{t}»' for t in related) + '.')
    months = sorted(sorted(b.get('months', []), key=lambda m: -abs(num(m['diff'])))[:24], key=lambda m: m['month'])
    tables = [{
        'tab': 'По месяцам', 'kind': 'table', 'money': [1, 2, 3, 4],
        'note': 'Роялти мастера по месяцам отчёта: до 24 месяцев с наибольшей разницей. Разница = ERP − Main.',
        'columns': ['Месяц', 'Main', 'ERP подтверждено', 'ERP ждёт', 'Разница'],
        'rows': [[m['month'], m['main'], m['erpB'], m['erpC'], m['diff']] for m in months],
    }] if months else []
    generated.append({
        'id': 'n-' + b['artistId'][:8], 'to': 'Кирилл', 'stake': f"{abs(diff):.2f}", 'nicks': [nick],
        'title': f"{nick}: ERP {ru(erp)} против Main {ru(main)} — кто прав?",
        'subtitle': f"Статус разбора: {status}",
        'story': '\n\n'.join(story),
        'scenarios': [{'label': label.capitalize(), 'value': signed(v), 'note': 'ERP − Main'} for label, v in parts],
        'options': [
            {'id': 'erp', 'label': 'Прав ERP', 'action': 'в ERP ничего не менять; разница — поправка к Main'},
            {'id': 'main', 'label': 'Прав Main', 'action': 'найти в ERP причину и исправить с основанием из ответа'},
            {'id': 'both', 'label': 'Частично оба — напишу, где кто', 'action': 'по вашему ответу'},
        ],
        'evidence': {'tables': tables, 'mainFilter': [{'nick': nick, 'limit': 60}], 'erpOps': [{'nick': nick, 'refs': '*'}],
                     **({'report': report_of[nick]} if nick in report_of else {})},
    })
generated.sort(key=lambda q: -float(q['stake']))
json.dump(hand + generated, open(OUT, 'w', encoding='utf8'), ensure_ascii=False, indent=1)
print(f"{len(hand)} hand-written + {len(generated)} from the list (difference at least {MIN:g})")
