"""D-295: the per-nickname totals of the sheet FINANCE of a Main workbook (Σ Income, Σ Expense, Σ Ads (posted),
BALANCE), read-only, stdlib only. The control of the row selection of the reconciliation.

    python3 -I packages/backend/scripts/reconcile/main_finance.py <Main.xlsx> <out.json>
"""
import json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mvp'))
import xl

wb = xl.load(sys.argv[1])
out = {}
head = None
for r in xl.rows(wb['FINANCE']):
    r = list(r) + [None] * 16
    if head is None:
        if r[10] == 'Nickname' and r[11] == 'Σ Income':
            head = True
        continue
    nick = r[10]
    if not isinstance(nick, str) or not nick.strip():
        continue
    num = lambda v: float(v) if isinstance(v, (int, float)) else 0.0
    out[nick] = {'income': num(r[11]), 'expense': num(r[12]), 'ads': num(r[13]), 'balance': num(r[14])}
json.dump(out, open(sys.argv[2], 'w', encoding='utf-8'), ensure_ascii=False, indent=0)
print(len(out), 'nicknames;', 'income %.2f expense %.2f ads %.2f balance %.2f' % tuple(sum(v[k] for v in out.values()) for k in ('income', 'expense', 'ads', 'balance')))
