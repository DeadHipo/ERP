"""The managers' case books: one xlsx per pseudonym with what the ERP holds (case-data.ts), what Main holds (its rows)
and the bridge between the two balances. Read-only on its inputs. Pseudonyms and ISRCs only.

  python3 -I case_books.py <json dir of case-data.ts> <base.json of main-by-nick.ts> <cash_rows.json> <out dir> [verdicts.csv|-] [sellers.txt|-] [dir of investigations with nicks.json]

The books go to <out dir>/<group>/<pseudonym>.xlsx, the list of all of them to <out dir>/Общий список.xlsx.
"""
import csv, json, os, re, sys
import datetime as _dt
TODAY = _dt.date.today().strftime('%d.%m.%Y')
from collections import defaultdict
from decimal import Decimal as D
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

JSON_DIR, BASE, ROWS, OUT = sys.argv[1:5]
VERDICTS = sys.argv[5] if len(sys.argv) > 5 and sys.argv[5] != '-' else None
SELLERS = set(open(sys.argv[6], encoding='utf8').read().split()) if len(sys.argv) > 6 and sys.argv[6] != '-' else set()
CASES = sys.argv[7] if len(sys.argv) > 7 else None
case_of = json.load(open(os.path.join(CASES, 'nicks.json'), encoding='utf8')) if CASES else {}
# what changed in the store after the investigation (optional `after.json` beside nicks.json: pseudonym -> text)
AFTER = os.path.join(CASES, 'after.json') if CASES else None
after_of = json.load(open(AFTER, encoding='utf8')) if AFTER and os.path.exists(AFTER) else {}


def clean(t):
    return re.sub(r'\*\*|`', '', t).strip()


def case_text(nick):
    """The investigation of the pseudonym (markdown) as lines, and its first paragraph for the lists."""
    if nick not in case_of:
        return None, ''
    lines = open(os.path.join(CASES, case_of[nick]), encoding='utf8').read().split('\n')
    plain = [clean(l) for l in lines if l.strip() and not l.lstrip().startswith(('|', '#'))]
    return lines, ' '.join(plain)[:600]
os.makedirs(OUT, exist_ok=True)
base = {l['key']: l for l in json.load(open(BASE, encoding='utf8'))}
rows_all = json.load(open(ROWS, encoding='utf8'))
by_nick = defaultdict(list)
for r in rows_all:
    by_nick[r['nickname']].append(r)
verdicts = {}
if VERDICTS:
    for r in csv.DictReader(open(VERDICTS, encoding='utf-8-sig'), delimiter=';'):
        verdicts[r['ник']] = r

FONT = Font(name='Arial', size=10)
BOLD = Font(name='Arial', size=10, bold=True)
TITLE = Font(name='Arial', size=14, bold=True)
HEAD = PatternFill('solid', fgColor='DDE3EA')
SELF = PatternFill('solid', fgColor='FFF4CC')
FILL_IN = PatternFill('solid', fgColor='FFFF00')
NOTE = PatternFill('solid', fgColor='FDE9E7')
THIN = Side(style='thin', color='BBBBBB')
MONEY = '#,##0.00;[Red]-#,##0.00;-'
PCT = '0.00'
d = lambda v: D(str(v or 0))
f2 = lambda v: float(d(v).quantize(D('0.01')))
g = lambda v: f'{float(d(v)):g}'


def sheet(wb, name, widths):
    ws = wb.create_sheet(name)
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w
    return ws


def table(ws, top, headers, data, money=(), pct=(), wrap=(), mark=None, autofilter=True):
    """Writes a header row at `top` and the data under it; returns the next free row."""
    for c, h in enumerate(headers, 1):
        cell = ws.cell(top, c, h)
        cell.font, cell.fill = BOLD, HEAD
        cell.alignment = Alignment(wrap_text=True, vertical='center')
        cell.border = Border(bottom=THIN)
    for i, row in enumerate(data, top + 1):
        for c, v in enumerate(row, 1):
            cell = ws.cell(i, c, v)
            cell.font = FONT
            if c in money:
                cell.number_format = MONEY
            if c in pct:
                cell.number_format = PCT
            if c in wrap:
                cell.alignment = Alignment(wrap_text=True, vertical='top')
            if mark and mark(row):
                cell.fill = SELF
    if autofilter and data:
        ws.auto_filter.ref = f'A{top}:{get_column_letter(len(headers))}{top + len(data)}'
    return top + len(data) + 2


def text(ws, row, value, font=FONT, fill=None, merge_to=None, height=None):
    cell = ws.cell(row, 1, value)
    cell.font = font
    cell.alignment = Alignment(wrap_text=True, vertical='top')
    if fill:
        cell.fill = fill
    if merge_to:
        ws.merge_cells(start_row=row, start_column=1, end_row=row, end_column=merge_to)
    if height:
        ws.row_dimensions[row].height = height
    return row + 1


def main_row_no(op):
    m = re.search(r'main(?:-row)?:(\d+)', (op.get('ref') or '') + ' ' + (op.get('comment') or ''))
    return int(m.group(1)) if m else None


QUARTER = {'01': 'Q1', '02': 'Q1', '03': 'Q1', '04': 'Q2', '05': 'Q2', '06': 'Q2', '07': 'Q3', '08': 'Q3', '09': 'Q3', '10': 'Q4', '11': 'Q4', '12': 'Q4'}


def main_pub_quarter(r):
    """Main dates a B17 row at the month after the quarter's end; ASCAP and the recalculation carry their own mark."""
    if 'ASCAP' in r['comment']:
        return 'ASCAP'
    if 'DEC-PUB' in r['comment']:
        return 'перерасчёт B17 (декабрь 2026)'
    m = r.get('reportMonth')
    if not m:
        return 'без периода'
    y, mo = int(m[:4]), int(m[5:7]) - 1
    if mo == 0:
        y, mo = y - 1, 12
    return f'{y}-{QUARTER[f"{mo:02d}"]}'


def build(path):
    j = json.load(open(path, encoding='utf8'))
    # the book 0to8 only: Main holds no other book, and the managers look at 0to8
    BOOK = '0to8'
    elsewhere = {t['isrc'] for t in j['masterByTrack'] if t['book'] != BOOK} - {t['isrc'] for t in j['masterByTrack'] if t['book'] == BOOK}
    j['masterByMonth'] = [x for x in j['masterByMonth'] if x['book'] == BOOK]
    j['masterByTrack'] = [x for x in j['masterByTrack'] if x['book'] == BOOK]
    j['publishing'] = [x for x in j['publishing'] if x['book'] == BOOK]
    j['ads'] = [x for x in j['ads'] if x['book'] in (BOOK, '')]
    j['operations'] = [x for x in j['operations'] if x['book'] in (BOOK, '')]
    for k in ('tracks', 'splits', 'participations', 'buyouts'):
        j[k] = [x for x in j[k] if x['isrc'] not in elsewhere]
    b = base.get(j['id'])
    nick = j['pseudonym']
    nicks = b['nicknames'] if b else [nick]
    mrows = sorted([r for n in nicks for r in by_nick.get(n, [])], key=lambda r: r['rowNo'])
    v = verdicts.get(nick)
    is_seller = any(x['isSelf'] for x in j['buyouts'])
    wb = Workbook()
    wb.remove(wb.active)

    # ---------- 1. Сводка
    ws = sheet(wb, 'Сводка', [44, 16, 16, 16, 60, 60, 22, 40])
    r = text(ws, 1, f'{nick}: остаток в ERP и в Main', TITLE, merge_to=8)
    r = text(ws, r, f'Только книга 0to8, с обеих сторон. ERP — живая база на {TODAY}, Main — выгрузка от 14.12.2026. Ники Main: {", ".join(nicks)}. Знак разницы: ERP минус Main (плюс — ERP насчитал артисту больше).', merge_to=8, height=30)
    notes = []
    if not j['hasOwner']:
        notes.append('У псевдонима в ERP не задан владелец: деньги по нему ждут и выплатить их нельзя, пока владелец не назначен.')
    notes.append('Договоры в ERP сейчас приняты рабочим допущением владельца от 15.12.2026 («договор есть везде»): отметка «допущение» на листе «Сплиты» значит, что реального документа за строкой нет.')
    notes.append('По месяцам ERP и Main не сравниваются: Main фиксирует месяц так, как посчитал тогда, и доплачивает задним числом; ERP пересчитывает всю историю по сегодняшним сплитам. Сравнивать нужно итоги.')
    if is_seller:
        notes.append('Артист продал каталог (лист «Выкуп»). В ERP выкуп действует с самого начала: доля продавца на выкупленных треках уходит лейблу за всю историю, а выплаты до выкупа закрыты корректировкой. В Main начисления до выкупа остаются, а цена выкупа записана расходом артиста. Разница по таким артистам — разница способа учёта.')
    for n in notes:
        r = text(ws, r, n, fill=NOTE, merge_to=8, height=32)
    r += 1
    if b:
        m, e, df = b['main'], b['erp'], b['diff']
        erp_split = d(e['masterB']) + d(e['masterC'])
        erp_roy = erp_split + d(e.get('creditMaster')) + d(e.get('buyoutClosing'))
        roy_parts = f'По сплитам и участиям ERP артисту начислено {erp_split:,.2f} за всю историю'
        if d(e.get('buyoutClosing')) != 0:
            roy_parts += f'; плюс корректировка закрытия выкупа {d(e["buyoutClosing"]):,.2f} (выплаты до выкупа, которые ERP не взыскивает)'
        if d(e.get('creditMaster')) != 0:
            roy_parts += f'; плюс корректировки мастера {d(e["creditMaster"]):,.2f} (лист «Выплаты и авансы»)'
        erp_pub = d(m['publishing']) + d(df['publishing'])
        main_exp = d(m['expenseLoaded']) + d(m['expenseNotLoaded'])
        erp_exp = main_exp - d(df['expense'])
        erp_ads = d(m['ads']) - d(df['ads'])
        main_bal = d(m['financeBalance'])
        erp_like_main = main_bal + d(df['total'])
        pos = d(e['position'])
        data = [
            ['Роялти (мастер), за вычетом долей участников' + (', с закрытием выкупа' if d(e.get('buyoutClosing')) != 0 else ''), f2(m['royalties']), f2(erp_roy), f2(df['royalties'])],
            ['Паблишинг (B17 и ASCAP)', f2(m['publishing']), f2(erp_pub), f2(df['publishing'])],
            ['Выплаты, авансы, вычеты (со знаком минус)', -f2(main_exp), -f2(erp_exp), f2(df['expense'])],
            ['Реклама (со знаком минус)', -f2(m['ads']), -f2(erp_ads), f2(df['ads'])],
            ['Остаток по этим четырём строкам', f2(main_bal), f2(erp_like_main), f2(df['total'])],
            ['Остаток, как его показывает система', f2(main_bal), f2(pos), f2(pos - main_bal)],
            ['Готово к выплате (минус считается нулём)', f2(max(main_bal, D(0))), f2(max(pos, D(0))), f2(max(pos, D(0)) - max(main_bal, D(0)))],
        ]
        r = text(ws, r, 'Итоги', BOLD)
        r = table(ws, r, ['', 'Main', 'ERP', 'ERP − Main'], data, money=(2, 3, 4), autofilter=False)
        if abs(pos - erp_like_main) >= D('0.5'):
            unrec = d(j['balance'].get('byLabel', {}).get('0to8', {}).get('unrecouped'))
            why = []
            if unrec > 0:
                why.append(f'непогашенный аванс {unrec:,.2f}: Main сразу пишет аванс минусом, ERP ждёт, пока он погасится из дохода, и остаток в минус не уводит')
            if d(e.get('buyouts')) > 0:
                why.append(f'цена выкупа {d(e["buyouts"]):,.2f}: в Main это расход артиста, в ERP — отдельная операция вне остатка')
            known = (unrec if unrec > 0 else D(0)) + d(e.get('buyouts'))
            if abs(pos - erp_like_main - known) >= D('0.5'):
                why.append(f'ещё {pos - erp_like_main - known:,.2f} — строки Main, которые сверка не относит ни к одной из четырёх составляющих (нижняя таблица листа «Выплаты и авансы»), и корректировки ERP')
            r = text(ws, r - 1, 'В ERP остаток системы отличается от суммы четырёх строк на ' + f'{pos - erp_like_main:,.2f}' + ': ' + '; '.join(why) + '.', merge_to=8, height=32) + 1
        # the bridge
        r = text(ws, r, 'Из чего складывается разница — по каждой строке нужно решение', BOLD)
        pubq_e, pubq_m = defaultdict(D), defaultdict(D)
        for p in j['publishing']:
            if p['book'] == '0to8':
                pubq_e[p['period']] += d(p['amount'])
        for o in j['operations']:
            if o['area'] == 'publishing' and o['kind'] in ('credit', 'adjustment') and o['book'] == '0to8':
                pubq_e['ASCAP'] -= d(o['amount'])
        for x in mrows:
            if x['category'] == 'Publishing' and x['side'] == 'income':
                pubq_m[main_pub_quarter(x)] += d(x['amountRaw'])
        pub_bits = [f'{k}: ERP {pubq_e.get(k, D(0)):,.2f} / Main {pubq_m.get(k, D(0)):,.2f}' for k in sorted(set(pubq_e) | set(pubq_m)) if abs(pubq_e.get(k, D(0)) - pubq_m.get(k, D(0))) >= 1]
        carve_rows = [x for x in mrows if x.get('load') == 'carve_pair']
        unpaired = [x for x in mrows if x['side'] == 'expense' and x.get('load') in ('not_loaded', 'review') and x['category'] != 'Publishing']
        bridge = [
            ['Роялти', f2(df['royalties']),
             roy_parts + ' (листы «Наш расчёт по месяцам», «Роялти по трекам», «Сплиты»).',
             f'Main начислил {d(m["royalties"]) + d(m["carveNetted"]):,.2f} и снял долями участников {d(m["carveNetted"]):,.2f} ({len(carve_rows)} строк «вычет доли», лист «Доли участников»).',
             'Сплиты; Доли участников'],
            ['Паблишинг', f2(df['publishing']),
             'Сводки B17 по кварталам и выписки ASCAP, разнесённые по песням (лист «Паблишинг»).',
             ('Расходится по периодам: ' + '; '.join(pub_bits[:8])) if pub_bits else 'По периодам совпадает.',
             'Паблишинг'],
            ['Выплаты, авансы, вычеты', f2(df['expense']),
             'Операции ERP загружены из строк Main построчно (лист «Выплаты и авансы»).',
             (f'Строк расхода Main, не загруженных в ERP или под вопросом: {len(unpaired)} на {sum(d(x["amountRaw"]) for x in unpaired):,.2f}.' if unpaired else 'Все строки расхода Main загружены.'),
             'Выплаты и авансы'],
            ['Реклама', f2(df['ads']),
             f'ERP списал {erp_ads:,.2f}: расход на трек делится по сплиту месяца; до 2025-12 — вычеты по строкам Main (лист «Реклама»).',
             f'Main списал {d(m["ads"]):,.2f} (колонка Ads листа FINANCE).',
             'Реклама'],
        ]
        bridge = [x + ['', ''] for x in bridge if abs(D(str(x[1]))) >= D('0.5')]
        for x in bridge:
            x[1] = float(x[1])
        if not bridge:
            bridge = [['Разницы по составляющим нет', 0.0, '', '', '', '', '']]
        top = r
        r = table(ws, r, ['Отличие', 'ERP − Main', 'Почему так в ERP', 'Почему так в Main', 'Где смотреть', 'Решение менеджера: как в ERP / как в Main / иначе', 'Комментарий'], bridge, money=(2,), wrap=(3, 4, 5, 6, 7), autofilter=False)
        for i in range(top + 1, top + 1 + len(bridge)):
            ws.cell(i, 6).fill = FILL_IN
            ws.cell(i, 7).fill = FILL_IN
            ws.row_dimensions[i].height = 62
        r = text(ws, r - 1, 'Жёлтые ячейки заполняет менеджер. Пример заполнения: «как в Main — MC получает долю с июня 2025, договор № …».', merge_to=8) + 1
    else:
        r = text(ws, r, 'Ника нет в сверке с Main: в Main по нему нет строк.', BOLD) + 1
    case_lines, case_lead = case_text(nick)
    if nick in after_of:
        r = text(ws, r, 'После разбора (на ' + TODAY + '): ' + after_of[nick], BOLD, fill=SELF, merge_to=8, height=60)
    if case_lines:
        r = text(ws, r, 'Подробный разбор — на листе «Разбор» (кто не прав, суммы по причинам, что сделать)', BOLD, fill=FILL_IN, merge_to=8)
        r = text(ws, r, case_lead, merge_to=8, height=90)
        cs = sheet(wb, 'Разбор', [46, 16, 40, 40, 30, 30])
        rr = text(cs, 1, 'Разбор случая отдельным следователем (15.12.2026). Выводы — предложения: в базе ничего не менялось, решения принимает владелец. Доли «по договору» взяты из индекса договоров, сами PDF не открывались.', fill=NOTE, merge_to=6, height=32) + 1
        for line in case_lines:
            line = line.rstrip()
            if not line:
                continue
            if line.lstrip().startswith('|'):
                cells = [clean(c) for c in line.strip().strip('|').split('|')]
                if all(re.fullmatch(r':?-+:?', c) for c in cells):
                    continue
                for ci, val in enumerate(cells[:6], 1):
                    c = cs.cell(rr, ci, val)
                    c.font = FONT
                    c.alignment = Alignment(wrap_text=True, vertical='top')
                    c.border = Border(bottom=THIN)
                cs.row_dimensions[rr].height = min(15 * max(1, max(len(x) for x in cells) // 38 + 1), 150)
                rr += 1
            elif line.startswith('#'):
                rr = text(cs, rr + 1, clean(line.lstrip('# ')), BOLD, merge_to=6)
            else:
                t = clean(line)
                rr = text(cs, rr, t, merge_to=6, height=min(15 * (len(t) // 150 + 1), 150))
    elif v:
        r = text(ws, r, 'Что показал наш разбор', BOLD)
        r = text(ws, r, v.get('причина', ''), merge_to=8, height=75)
        r = text(ws, r, f'Предварительный вывод: {v.get("вердикт", "")} (уверенность: {v.get("уверенность", "")}).', BOLD, merge_to=8)
        if v.get('вопрос владельцу'):
            r = text(ws, r, 'Вопрос: ' + v['вопрос владельцу'], BOLD, fill=FILL_IN, merge_to=8, height=45)

    # ---------- 2. Наш расчёт по месяцам
    ws = sheet(wb, 'Наш расчёт по месяцам', [10, 10, 18, 18, 10, 14, 110])
    text(ws, 1, 'Как ERP начислил роялти по отчётным месяцам Believe. «Доход треков» — всё, что пришло от Believe по трекам, где у артиста есть доля. В колонке «Что изменилось» — версии сплитов и участия, которые начали действовать в этом месяце.', merge_to=7, height=32)
    title_of = {t['isrc']: t['title'] for t in j['tracks']}
    events = defaultdict(list)
    seen = defaultdict(list)
    for s in j['splits']:
        seen[(s['isrc'], s['from'])].append(s)
    prev = {}
    for (isrc, frm), ss in sorted(seen.items()):
        own = sum((d(s['percent']) for s in ss if s['isSelf']), D(0))
        others = sorted(f'{s["who"]} {g(s["percent"])}%{" (MC)" if s["mc"] else ""}' for s in ss if not s['isSelf'] and s['who'])
        if isrc in prev and frm > '1970-01':
            p_own, p_others = prev[isrc]
            if p_own != own or p_others != others:
                added = [o for o in others if o not in p_others]
                events[frm].append(f'{title_of.get(isrc) or isrc}: доля артиста {g(p_own)}% → {g(own)}%' + (f', новые или изменённые строки: {", ".join(added)}' if added else ''))
        prev[isrc] = (own, others)
    for p in j['participations']:
        if p['from'] > '1970-01':
            events[p['from']].append(f'{title_of.get(p["isrc"]) or p["isrc"]}: участие {p["who"]} {g(p["percent"])}%')
    data = []
    for x in j['masterByMonth']:
        ev = events.get(x['month'], []) if x['book'] == '0to8' else []
        ev_text = '; '.join(ev[:6]) + (f' … и ещё {len(ev) - 6}' if len(ev) > 6 else '')
        net = d(x['net'])
        data.append([x['month'], x['book'], f2(net), f2(x['own']), float((d(x['own']) / net * 100).quantize(D('0.01'))) if net else 0.0, f2(x['waiting']), ev_text])
    table(ws, 3, ['Месяц', 'Книга', 'Доход треков', 'Начислено артисту', '% артиста', 'из них ждёт', 'Что изменилось в сплитах с этого месяца'], data, money=(3, 4, 6), pct=(5,), wrap=(7,))
    ws.freeze_panes = 'A4'

    # ---------- 3. Роялти по трекам
    ws = sheet(wb, 'Роялти по трекам', [16, 44, 16, 36, 16, 16, 10, 10, 10, 10])
    text(ws, 1, 'Сколько каждый трек принёс за всю историю и сколько из этого начислено артисту. Отсортировано по начисленному.', merge_to=9)
    data = [[t['isrc'], t['title'], t['upc'], t['release'], f2(t['net']), f2(t['own']), float((d(t['own']) / d(t['net']) * 100).quantize(D('0.01'))) if d(t['net']) else 0.0, t['first'], t['last'], t['book']] for t in j['masterByTrack']]
    table(ws, 3, ['ISRC', 'Трек', 'UPC', 'Релиз', 'Доход трека', 'Начислено артисту', '% в среднем', 'Первый месяц', 'Последний месяц', 'Книга'], data, money=(5, 6), pct=(7,))
    ws.freeze_panes = 'A4'

    # ---------- 4. Сплиты
    ws = sheet(wb, 'Сплиты', [16, 40, 12, 10, 10, 26, 10, 8, 30, 44, 40])
    text(ws, 1, 'Все версии сплитов и участия на треках артиста. Версия действует с месяца «С» до месяца «По» (не включая его); пусто — действует сейчас; 1970-01 — с самого начала. Жёлтым выделены строки самого артиста. «Основание» — документ, на котором стоит строка.', merge_to=11, height=32)
    def basis(doc):
        if not doc['kind']:
            return 'нет документа'
        kinds = {'label_decision': 'решение лейбла', 'contract': 'договор', 'appendix': 'приложение к договору', 'assumption': 'допущение совета', 'buyout': 'договор выкупа', 'adjustment_basis': 'основание корректировки', 'advance_basis': 'основание аванса'}
        s = kinds.get(doc['kind'], doc['kind'])
        if doc['title']:
            s += ': ' + doc['title']
        if 'Допущение владельца' in doc['title']:
            s = 'допущение (реального документа нет): ' + doc['title']
        return s + ('' if doc['approved'] else ' — не утверждён')
    data = [[s['isrc'], title_of.get(s['isrc'], ''), 'сплит', s['from'], s['to'], s['who'], float(d(s['percent'])) if s['percent'] else None, 'да' if s['mc'] else '', basis(s['doc']), s['note'], ''] for s in j['splits']]
    data += [[p['isrc'], title_of.get(p['isrc'], ''), 'участие', p['from'], p['to'], p['who'], float(d(p['percent'])), '', basis(p['doc']), p['note'], f'база: {p["base"]}, из: {p["funded"]}'] for p in j['participations']]
    data.sort(key=lambda x: (x[0], x[3], x[2]))
    table(ws, 3, ['ISRC', 'Трек', 'Вид', 'С', 'По', 'Кто', '%', 'MC', 'Основание', 'Примечание', 'Как считается участие'], data, pct=(7,), mark=lambda row: row[5] == nick)
    ws.freeze_panes = 'A4'

    # ---------- 5. Доли участников
    ws = sheet(wb, 'Доли участников', [16, 40, 26, 16, 16, 4, 10, 12, 16, 90])
    text(ws, 1, 'Слева — сколько ERP за всю историю отдал другим участникам на релизах артиста (по сплитам и участиям; доля лейбла не показана). Справа — строки Main «вычет доли»: так Main снимал с артиста доли участников, обычно разово за несколько месяцев. Сравнивать нужно суммы по участнику и релизу.', merge_to=10, height=32)
    rel = {}
    for t in j['masterByTrack']:
        rel.setdefault(t['upc'], t['release'] or t['title'])
    left = sorted([[o['upc'], o['release'] or rel.get(o['upc'], ''), o['who'], o['how'], f2(o['amount'])] for o in j['others'] if o['who'] != 'лейбл'], key=lambda x: (-x[4], x[1]))
    table(ws, 3, ['UPC', 'Релиз', 'Кому', 'Как', 'ERP отдал'], left, money=(5,), autofilter=False)
    right = [[x['rowNo'], x.get('reportMonth') or '', f2(x['amountRaw']), x['comment']] for x in mrows if x.get('load') == 'carve_pair' or 'вычет доли' in x['comment'].lower()]
    for c, h in enumerate(['Строка Main', 'Месяц', 'Main снял', 'Комментарий Main'], 7):
        cell = ws.cell(3, c, h)
        cell.font, cell.fill = BOLD, HEAD
    for i, row in enumerate(right, 4):
        for c, val in enumerate(row, 7):
            cell = ws.cell(i, c, val)
            cell.font = FONT
            if c == 9:
                cell.number_format = MONEY
    ws.freeze_panes = 'A4'

    # ---------- 6. Паблишинг
    ws = sheet(wb, 'Паблишинг', [30, 16, 16, 16, 4, 12, 12, 16, 80])
    text(ws, 1, 'Паблишинг по периодам: что начислил ERP по сводкам B17 и выпискам ASCAP и что занёс Main. Строка Main «перерасчёт B17» — одна сумма за несколько кварталов, поэтому сравнивать нужно итог, а не каждый квартал. Ниже — раскладка ERP по песням и строки Main как есть.', merge_to=9, height=32)
    if b:
        data = [[k, f2(pubq_m.get(k, 0)), f2(pubq_e.get(k, 0)), f2(pubq_e.get(k, D(0)) - pubq_m.get(k, D(0)))] for k in sorted(set(pubq_e) | set(pubq_m))]
        r = table(ws, 3, ['Период', 'Main', 'ERP', 'ERP − Main'], data, money=(2, 3, 4), autofilter=False)
    else:
        r = 3
    songs = defaultdict(lambda: [D(0), D(0)])
    for p in j['publishing']:
        k = (p['period'], p['work'], p['percent'], p['category'], p['book'])
        songs[k][0] += d(p['payable'])
        songs[k][1] += d(p['amount'])
    data = [[k[0], k[1], k[4], f2(val[0]), float(d(k[2])), f2(val[1]), 'подтверждено' if k[3] == 'B' else 'ждёт'] for k, val in sorted(songs.items(), key=lambda kv: (kv[0][0], -kv[1][1]))]
    r = text(ws, r, 'ERP: сводки B17 по песням', BOLD)
    r = table(ws, r, ['Квартал', 'Песня', 'Книга', 'Пришло по песне', '% артиста', 'Начислено', 'Статус'], data, money=(4, 6), pct=(5,), autofilter=False)
    data = [[o['date'], o['kind'], -f2(o['amount']), o['comment']] for o in j['operations'] if o['area'] == 'publishing' and o['kind'] in ('credit', 'adjustment', 'writeoff')]
    if data:
        r = text(ws, r, 'ERP: ASCAP и корректировки паблишинга', BOLD)
        r = table(ws, r, ['Дата', 'Вид', 'Сумма', 'Комментарий'], data, money=(3,), autofilter=False)
    data = [[x['rowNo'], x['date'], main_pub_quarter(x), ('доход' if x['side'] == 'income' else 'расход'), f2(x['amountRaw']), x['comment']] for x in mrows if x['category'] == 'Publishing']
    r = text(ws, r, 'Main: строки паблишинга', BOLD)
    table(ws, r, ['Строка', 'Дата', 'Период', 'Вид', 'Сумма', 'Комментарий Main'], data, money=(5,), wrap=(6,), autofilter=False)

    # ---------- 7. Реклама
    ws = sheet(wb, 'Реклама', [10, 16, 44, 16, 70])
    text(ws, 1, 'Что ERP списал с артиста за рекламу. С декабря 2025 — расходы на трек, поделённые по сплиту месяца. До этого — вычеты, перенесённые из Main по месяцам. Main ведёт рекламу одной суммой на ника (итог на листе «Сводка»).', merge_to=5, height=32)
    data = [[a['month'], a.get('isrc') or '', title_of.get(a.get('isrc') or '', ''), f2(a['amount']), 'расход на трек, доля артиста по сплиту месяца'] for a in j['ads']]
    data += [[o['date'][:7], '', '', f2(o['amount']), o['comment']] for o in j['operations'] if o['ref'].startswith('main-ads:')]
    data.sort(key=lambda x: x[0])
    table(ws, 3, ['Месяц', 'ISRC', 'Трек', 'Списано', 'Откуда'], data, money=(4,))
    ws.freeze_panes = 'A4'

    # ---------- 8. Выплаты и авансы
    ws = sheet(wb, 'Выплаты и авансы', [12, 16, 14, 12, 12, 50, 12, 14, 60])
    text(ws, 1, 'Операции ERP по артисту и строка Main, из которой каждая загружена. Ниже — строки расхода Main, которых в ERP нет или которые под вопросом.', merge_to=9)
    kinds = {'payout': 'выплата', 'advance': 'аванс', 'deduction': 'вычет', 'credit': 'начисление', 'return': 'возврат', 'buyout': 'цена выкупа', 'forgiveness': 'прощение аванса', 'writeoff': 'списание', 'adjustment': 'корректировка'}
    main_by_no = {x['rowNo']: x for x in mrows}
    used = set()
    data = []
    for o in j['operations']:
        if o['ref'].startswith('main-ads:'):
            continue
        no = main_row_no(o)
        mr = main_by_no.get(no) if no else None
        if mr and abs(d(mr['amountRaw']) - d(o['amount']).copy_abs()) > 1:
            mr = None  # a row number of an older Main: not the same row
        if mr:
            used.add(no)
        amount = f2(o['amount'])
        if o['kind'] in ('credit', 'adjustment'):
            amount = -amount  # stored negated: shown as the effect on the artist
        data.append([o['date'], kinds.get(o['kind'], o['kind']), amount, 'паблишинг' if o['area'] == 'publishing' else 'мастер', o['book'], o['comment'], mr['rowNo'] if mr else '', f2(mr['amountRaw']) if mr else None, mr['comment'] if mr else ''])
    r = table(ws, 3, ['Дата', 'Вид в ERP', 'Сумма', 'Раздел', 'Книга', 'Комментарий ERP', 'Строка Main', 'Сумма в Main', 'Комментарий Main'], data, money=(3, 8), wrap=(6, 9))
    left_rows = [x for x in mrows if x['side'] == 'expense' and x['rowNo'] not in used and x.get('load') != 'carve_pair' and d(x['amountRaw']) != 0]
    data = [[x['rowNo'], x['date'], x['category'], f2(x['amountRaw']), 'да' if x['ignoreFlag'] else '', x['comment']] for x in left_rows]
    r = text(ws, r, 'Main: строки расхода без пары в ERP (по номеру строки)', BOLD)
    table(ws, r, ['Строка', 'Дата', 'Категория', 'Сумма', 'Скрыта из отчёта артиста', 'Комментарий Main'], data, money=(4,), wrap=(6,), autofilter=False)

    # ---------- 9. Строки Main
    ws = sheet(wb, 'Строки Main', [10, 12, 10, 10, 14, 16, 12, 90])
    text(ws, 1, 'Все строки листа INCOME / EXPENSE из Main по никам артиста, как есть. Флаг «скрыта из отчёта» прячет строку от артиста, но остаток Main её учитывает.', merge_to=8)
    data = [[x['rowNo'], x['date'], x.get('reportMonth') or '', 'доход' if x['side'] == 'income' else 'расход', x['category'], f2(x['amountRaw']), 'да' if x['ignoreFlag'] else '', x['comment']] for x in mrows]
    table(ws, 3, ['Строка', 'Дата', 'Месяц', 'Вид', 'Категория', 'Сумма', 'Скрыта из отчёта', 'Комментарий'], data, money=(6,), wrap=(8,))
    ws.freeze_panes = 'A4'

    # ---------- 10. Выкуп
    own_items = [x for x in j['buyouts'] if x['isSelf']]
    if own_items:
        ws = sheet(wb, 'Выкуп', [16, 44, 12, 14, 16, 12, 40])
        text(ws, 1, 'Треки, по которым доля артиста выкуплена. «Действует с» = 1970-01-01 значит «с самого начала»: доля уходит лейблу за всю историю. Цена выкупа и закрытие — на листе «Выплаты и авансы» (виды «цена выкупа» и «корректировка»).', merge_to=7, height=32)
        data = [[x['isrc'], title_of.get(x['isrc'], ''), float(d(x['points'])), x['date'], x['start'], x['deal'], basis(x['doc']) if x['doc']['kind'] else 'ждёт договора'] for x in own_items]
        table(ws, 3, ['ISRC', 'Трек', 'Выкуплено, %', 'Дата выкупа', 'Действует с', 'Сделка', 'Документ'], data, pct=(3,))
        ws.freeze_panes = 'A4'

    for w in wb.worksheets:
        w.sheet_view.zoomScale = 100
    pay = (max(d(b['erp']['position']), D(0)) - max(d(b['main']['financeBalance']), D(0))) if b else D(0)
    # the whole difference, debts included: «к выплате» hides a pseudonym that owes in both systems
    full = (d(b['erp']['position']) - d(b['main']['financeBalance'])) if b else D(0)
    # an advance not recouped yet is a minus in Main at once and never a minus in the ERP: not a difference
    adv = max(full - d(b['diff']['total']), D(0)) if b and d(b['erp'].get('advances')) > 0 else D(0)
    real = full - adv
    size = max(abs(pay), abs(real))
    if j['id'] in SELLERS:
        group = '2 продавцы каталога'
    elif size > 1000:
        group = '1 разница больше 1000'
    elif size >= 50:
        group = '3 разница 50–1000'
    elif size >= 1:
        group = '4 разница 1–50'
    else:
        group = '5 сходится'
    os.makedirs(os.path.join(OUT, group), exist_ok=True)
    safe = re.sub(r'[\\/:*?"<>|]', '_', nick).strip().rstrip('.') or j['id'][:8]
    if safe.lower() in TAKEN:
        safe += ' ' + j['id'][:8]
    TAKEN.add(safe.lower())
    rel_path = f'{group}/{safe}.xlsx'
    wb.save(os.path.join(OUT, rel_path))
    return {'nick': nick, 'lead': case_lead, 'path': rel_path, 'group': group, 'b': b, 'v': v, 'pay': pay, 'full': full, 'adv': adv, 'real': real, 'hasOwner': j['hasOwner']}


TAKEN = set()
done = []
for name in sorted(os.listdir(JSON_DIR)):
    if name.endswith('.json'):
        done.append(build(os.path.join(JSON_DIR, name)))

# ---------- the list of all books
wb = Workbook()
ws = wb.active
ws.title = 'Список'
for i, w in enumerate([28, 24, 15, 15, 15, 15, 15, 15, 13, 13, 13, 13, 22, 70, 50, 20, 26, 40], 1):
    ws.column_dimensions[get_column_letter(i)].width = w
text(ws, 1, 'Артисты книги 0to8: к выплате по ERP и по Main', TITLE, merge_to=18)
text(ws, 2, 'ERP — живая база на ' + TODAY + ', Main — выгрузка от 14.12.2026. Разница = ERP − Main. Только книга 0to8 с обеих сторон. «К выплате» — остаток, где минус считается нулём; «Позиция» и «Полная разница» — с минусами, то есть с долгами артиста. Группа и порядок строк — по большей из двух разниц. Жёлтые колонки заполняет менеджер; книга артиста открывается по ссылке в колонке «Книга». Пример: «Иванов / как в Main / MC с июня 2025, договор № …».', merge_to=18, height=44)
STATUS = {'5 сходится': 'сходится', '2 продавцы каталога': 'продавец каталога: выкуп закрыт, с Main не сравнивается'}
data = []
for x in sorted(done, key=lambda x: -max(abs(x['pay']), abs(x['real']))):
    b, v = x['b'], x['v']
    if not b:
        continue
    status = (after_of[x['nick']].split(':')[0] if x['nick'] in after_of else None) or ('разобран подробно, лист «Разбор»' if x['lead'] else None) or (v['вердикт'] if v else None) or STATUS.get(x['group']) or 'не разбирался'
    if not x['hasOwner']:
        status += '; нет владельца'
    data.append([x['nick'], x['group'], f2(max(d(b['erp']['position']), D(0))), f2(max(d(b['main']['financeBalance']), D(0))), f2(x['pay']), f2(b['erp']['position']), f2(b['main']['financeBalance']), f2(x['full']), f2(x['adv']), f2(x['real']), f2(b['diff']['royalties']), f2(b['diff']['publishing']), f2(b['diff']['expense']), f2(b['diff']['ads']), status, (('СЕЙЧАС: ' + after_of[x['nick']] + ' | РАЗБОР ДО ПРАВКИ: ') if x['nick'] in after_of else '') + (x['lead'] or (v or {}).get('причина', '')), '' if x['lead'] else (v or {}).get('вопрос владельцу', ''), '', '', x['path']])
top = 4
table(ws, top, ['Ник', 'Группа', 'К выплате ERP', 'К выплате Main', 'Разница к выплате', 'Позиция ERP', 'Баланс Main', 'Полная разница', 'Непогашенный аванс', 'Разница без аванса', 'Роялти', 'Паблишинг', 'Выплаты и авансы', 'Реклама', 'Статус', 'Что показал разбор', 'Вопрос', 'Кто разбирает', 'Решение', 'Книга'], data, money=(3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14), wrap=(16, 17))
for i in range(top + 1, top + 1 + len(data)):
    ws.cell(i, 16).fill = FILL_IN
    ws.cell(i, 17).fill = FILL_IN
    c = ws.cell(i, 18)
    c.hyperlink = c.value
    c.font = Font(name='Arial', size=10, color='0563C1', underline='single')
ws.freeze_panes = 'B5'
wb.save(os.path.join(OUT, 'Общий список.xlsx'))
groups = defaultdict(lambda: [0, D(0), D(0)])
for x in done:
    groups[x['group']][0] += 1
    groups[x['group']][1] += abs(x['pay'])
    groups[x['group']][2] += abs(x['real'])
for g in sorted(groups):
    print(f'{g}: {groups[g][0]} books, Σ|разница к выплате| {groups[g][1]:,.2f}, Σ|разница без аванса| {groups[g][2]:,.2f}')
print(f'books: {len(done)} in {OUT}')
