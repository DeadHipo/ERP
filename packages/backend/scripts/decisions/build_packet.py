"""The packet of questions for the decision form: the authored questions (text, scenarios, options, pointers to the
data) joined with the data themselves. Read-only: the rows of Main, the per-pseudonym export of case-data.ts, the splits
of the store (psql in the postgres container) and the investigations. Pseudonyms, ISRCs and row numbers only.

  python3 -I build_packet.py <questions.src.json> <out questions.json> <json dir of case-data.ts> <cash_rows.json> <dir of investigations>

A question of the source: { id, to, stake, nicks, title, subtitle, story, known, aside, estimate, parts, scenarios,
options [{id, label, action, next}], evidence }; a task adds { kind: 'task', after: {question, option}, steps, done }
(the fields are described in journal.ts);
evidence may hold tables (ready tabs), mainRows, highlightRows, mainFilter [{nick, contains, limit}], erpOps
[{nick, refs | '*'}], isrcs, titleLike,
incomeNick, quotes [{who, when, text}], report. The packet replaces `evidence` with ready tabs
[{ tab, kind: table | text | quotes, ... }] so that a client only draws them.
"""
import datetime, glob, json, os, re, subprocess, sys

SRC, OUT, JSON_DIR, ROWS, CASES = sys.argv[1:6]
PSQL = ['docker', 'exec', '-i', 'royalty-erp-postgres-1', 'psql', '-U', 'erp', '-d', 'erp', '-At', '-F', '\t']

rows_all = json.load(open(ROWS, encoding='utf8'))
by_row = {r['rowNo']: r for r in rows_all}
case_by_nick = {}
for path in glob.glob(os.path.join(JSON_DIR, '*.json')):
    j = json.load(open(path, encoding='utf8'))
    case_by_nick[j['pseudonym']] = j


def sql(text):
    out = subprocess.run(PSQL, input=text, capture_output=True, text=True, check=True).stdout
    return [l.split('\t') for l in out.split('\n') if l]


def lit(values):
    for v in values:
        if not re.fullmatch(r"[A-Za-z0-9%_ ]+", v):
            raise SystemExit(f'unsafe value for SQL: {v}')
    return ','.join(f"'{v}'" for v in values)


def main_tab(ev):
    picked = [by_row[n] for n in ev.get('mainRows', []) if n in by_row]
    for f in ev.get('mainFilter', []):
        found = [r for r in rows_all if r['nickname'] == f['nick'] and f.get('contains', '').lower() in (r.get('comment') or '').lower()]
        picked += sorted(found, key=lambda r: r['rowNo'])[-f['limit']:] if f.get('limit') else found
    seen, rows, marks = set(), [], []
    hi = set(ev.get('highlightRows', []))
    for r in sorted(picked, key=lambda r: r['rowNo']):
        if r['rowNo'] in seen:
            continue
        seen.add(r['rowNo'])
        if r['rowNo'] in hi:
            marks.append(len(rows))
        rows.append([r['rowNo'], r.get('date') or '', r.get('reportMonth') or '', r['nickname'], r['type'], r['category'], r['amount'], r.get('comment') or ''])
    if not rows:
        return None
    return {'tab': 'Строки Main', 'kind': 'table', 'note': 'Лист INCOME / EXPENSE, выгрузка от 14.12.2026.', 'columns': ['Строка', 'Дата', 'Месяц отчёта', 'Ник', 'Тип', 'Категория', 'Сумма', 'Комментарий'], 'money': [6], 'rows': rows, 'highlight': marks}


def ops_tab(ev):
    rows, marks = [], []
    for spec in ev.get('erpOps', []):
        j = case_by_nick.get(spec['nick'])
        if not j:
            continue
        for o in j['operations']:
            if spec['refs'] == '*' or any(ref == (o.get('comment') or '').split(' ')[0] for ref in spec['refs']):
                rows.append([spec['nick'], o['date'], KIND.get(o['kind'], o['kind']), o['amount'], o.get('area') or '', (o.get('comment') or '')[:120]])
    if not rows:
        return None
    return {'tab': 'Операции ERP', 'kind': 'table', 'note': 'Действующие операции в живой базе. Выключенные сюда не попадают.', 'columns': ['Ник', 'Дата', 'Вид', 'Сумма', 'Раздел', 'Откуда'], 'money': [3], 'rows': rows, 'highlight': marks}


KIND = {'payout': 'выплата', 'advance': 'аванс', 'deduction': 'вычет', 'credit': 'начисление', 'return': 'возврат', 'buyout': 'выкуп', 'forgiveness': 'прощение', 'writeoff': 'списание', 'adjustment': 'корректировка'}


def isrcs_of(ev):
    isrcs = list(ev.get('isrcs', []))
    for like in ev.get('titleLike', []):
        isrcs += [r[0] for r in sql(f"select distinct isrc from owners.tracks where title ilike {lit([like])} order by 1")]
    return isrcs


def splits_tab(isrcs):
    if not isrcs:
        return None
    q = f"""select s.isrc, coalesce(t.title,''), to_char(s.valid_from,'YYYY-MM'), coalesce(to_char(s.valid_to,'YYYY-MM'),''),
      coalesce(string_agg(a.pseudonym||' '||trim(to_char(r.percent,'FM990.00'))||case when r.is_mc then ' (MC)' else '' end, ', ' order by r.percent desc, a.pseudonym),'без артистов'), s.origin
      from splits.splits s left join owners.tracks t on t.isrc=s.isrc and t.org_id=s.org_id left join splits.split_shares r on r.split_id=s.id left join owners.artists a on a.id=r.artist_id
      where s.isrc in ({lit(isrcs)}) and (s.valid_to is null or s.valid_to>s.valid_from) group by s.id, t.title order by 1,3"""
    rows = [[r[0], r[1], 'с начала' if r[2] <= '2000-01' else r[2], r[3] or 'действует', r[4], {'zero': 'zero-erp', 'manual': 'вручную'}.get(r[5], r[5])] for r in sql(q)]
    p = f"""select p.isrc, a.pseudonym, trim(to_char(p.percent,'FM990.00')), p.funded_from, to_char(p.valid_from,'YYYY-MM'), coalesce(to_char(p.valid_to,'YYYY-MM'),'')
      from splits.participations p join owners.artists a on a.id=p.artist_id where p.isrc in ({lit(isrcs)}) order by 1,5"""
    for r in sql(p):
        rows.append([r[0], 'участие', 'с начала' if r[4] <= '2000-01' else r[4], r[5] or 'действует', f"{r[1]} {r[2]} ({FUNDED.get(r[3], r[3])})", 'участие'])
    rows.sort(key=lambda r: (r[0], r[5] == 'участие', r[2]))
    return {'tab': 'Сплиты', 'kind': 'table', 'note': 'Версии сплита мастера в ERP по каждому ISRC и участия поверх них. Процент — от дохода трека.', 'columns': ['ISRC', 'Трек', 'С', 'По', 'Кто и сколько', 'Источник'], 'money': [], 'rows': rows, 'highlight': []}


FUNDED = {'artist_pool': 'из пула артистов', 'label_share': 'из доли лейбла', 'artist_share': 'из доли артиста', 'top': 'сверху'}


def income_tab(nick, isrcs):
    j = case_by_nick.get(nick)
    if not j or not isrcs:
        return None
    want = set(isrcs)
    rows = [[t['isrc'], t['title'], t['first'], t['last'], t['net'], t['own']] for t in j['masterByTrack'] if t['isrc'] in want and t['book'] == '0to8']
    if not rows:
        return None
    return {'tab': 'Доход треков', 'kind': 'table', 'note': f'Книга 0to8. «Доход» — чистый доход трека за период, «Артисту» — что ERP начислил нику {nick}.', 'columns': ['ISRC', 'Трек', 'Первый месяц', 'Последний месяц', 'Доход', 'Артисту'], 'money': [4, 5], 'rows': sorted(rows), 'highlight': []}


ID = r"`?\b[0-9a-f]{8}(?:(?:-[0-9a-f]{4}){1,3}(?:-[0-9a-f]{12})?(?:-?…|\.\.\.)?|-?…|\.\.\.)`?"
nick_by_id = {}


def readable(text):
    """An investigation for a person: a pseudonym's id becomes the pseudonym, the owner and every other id go."""
    if not nick_by_id:
        for row in sql("SELECT left(id::text, 8), pseudonym FROM owners.artists"):
            nick_by_id[row[0]] = row[1]
    def swap(m):
        nick = nick_by_id.get(m.group(0).strip('`')[:8])
        return f'«{nick}»' if nick else ''
    text = re.sub(r",?\s*владел\w*\s+" + ID, '', text)
    text = re.sub(r"(Псевдоним\w*)\s+((?:" + ID + r"(?:,\s*)?)+)", lambda m: f"{m.group(1)} {re.sub(ID, swap, m.group(2))}", text)
    text = re.sub(ID, swap, text)
    text = re.sub(r"Псевдоним\w*[\s,]*(?=[.,;]|$)", '', text, flags=re.M)
    text = re.sub(r"\(\s*,?\s*\)", '', text)
    text = re.sub(r"\(\s*,\s*", '(', text)
    text = re.sub(r"[ \t]+([,.;:])", r"\1", text)
    return re.sub(r"[ \t]{2,}", ' ', text)


def report_tab(name):
    if not name or not os.path.exists(os.path.join(CASES, name)):
        return None
    path = os.path.join(CASES, name)
    return {'tab': 'Разбор', 'kind': 'text', 'note': 'Разбор следователя до сегодняшних правок: цифры в нём могут быть старше карточки.', 'markdown': readable(open(path, encoding='utf8').read())}


CODE = re.compile(r"`|\b[\w-]+\.(?:ts|py|json|db)\b|\b[0-9a-f]{8}-[0-9a-f]{4}\b|\b[a-z]+[A-Z]\w*\(|mvp:main")
ENDS = ('.', '?', '!', '»', ')', '%')


NAMES = ('Кирилл', 'Богдан', 'Катя', 'Маша')


def check(q, by_id):
    """What a card must hold before a person reads it: nothing of the kitchen, no cut text, one decision, a known
    addressee; a task names the answer that starts it."""
    bad = []
    task = q.get('kind') == 'task'
    texts = {'title': q['title'], 'story': q['story'], 'known': q.get('known', ''), 'aside': q.get('aside', ''), 'done': q.get('done', '')}
    texts.update({f"option {o['id']}": f"{o['label']} {o['action']} {o.get('next', '')}" for o in q['options']})
    texts.update({f'step {i + 1}': t for i, t in enumerate(q.get('steps', []))})
    texts.update({f'part {i + 1}': f"{p['reason']} {p.get('whose', '')}" for i, p in enumerate(q.get('parts', []))})
    for where, t in texts.items():
        if CODE.search(t):
            bad.append(f'{where}: code or an id ({CODE.search(t).group(0)})')
    for where in ('story', 'aside', 'done'):
        if texts[where] and not texts[where].rstrip().endswith(ENDS):
            bad.append(f'{where}: the text is cut')
    for line in texts['known'].split('\n'):
        if line.strip() and not line.rstrip().endswith(ENDS):
            bad.append(f'known: the text is cut ({line[-30:]})')
    if q['to'] not in NAMES:
        bad.append(f"to: {q['to']} is not an addressee ({', '.join(NAMES)})")
    if re.search(r'\b(ваш|твой|твоё|твоя|ваше|ваша)\b', ' '.join(texts.values()), re.I):
        bad.append('a decision is signed by name, not «ваше» / «твоё»')
    if task or q.get('after'):
        after = q.get('after') or {}
        parent = by_id.get(after.get('question'))
        if not parent or not any(o['id'] == after.get('option') for o in parent['options']):
            bad.append(f'after: no such question and option ({after})')
    if task:
        if not q.get('steps') or not q.get('done'):
            bad.append('a task needs steps and done')
        if not 1 <= len(q['options']) <= 3:
            bad.append(f"{len(q['options'])} options, 1 to 3 are allowed")
    else:
        if not q['title'].rstrip().endswith('?'):
            bad.append('title: not a question')
        if 'кто прав' in q['title'].lower():
            bad.append('title: asks who is right, not what to decide')
        if not 2 <= len(q['options']) <= 3:
            bad.append(f"{len(q['options'])} options, 2 or 3 are allowed")
        if float(q['stake']) <= 0:
            bad.append('stake: nothing at stake')
        if q.get('parts') and abs(sum(float(p['amount']) for p in q['parts'])) < 0.005:
            bad.append('parts: the causes sum to nothing')
    if len(q['story']) > 700:
        bad.append(f"story: {len(q['story'])} characters, 700 at most")
    return bad


problems = []
packet = []
source = json.load(open(SRC, encoding='utf8'))
by_id = {q['id']: q for q in source}
if len(by_id) != len(source):
    raise SystemExit('two questions share an id')
for q in source:
    ev = q.pop('evidence', {})
    problems += [f"{q['id']}: {b}" for b in check(q, by_id)]
    isrcs = isrcs_of(ev)
    tabs = [*ev.get('tables', []), main_tab(ev), ops_tab(ev), splits_tab(isrcs), income_tab(ev.get('incomeNick'), isrcs)]
    if ev.get('quotes'):
        tabs.append({'tab': 'Чат', 'kind': 'quotes', 'quotes': ev['quotes']})
    tabs.append(report_tab(ev.get('report')))
    q['evidence'] = [t for t in tabs if t]
    packet.append(q)
if problems:
    raise SystemExit('the packet is not written, the cards break the rules:\n  ' + '\n  '.join(problems))
json.dump({'builtAt': datetime.datetime.now().isoformat(timespec='minutes'), 'questions': packet}, open(OUT, 'w', encoding='utf8'), ensure_ascii=False, indent=1)
for q in packet:
    print(q['id'], [f"{t['tab']}:{len(t.get('rows', []))}" for t in q['evidence']])
