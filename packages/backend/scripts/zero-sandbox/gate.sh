#!/usr/bin/env bash
# The gate of §14.1 of docs/идеи/интеграция_в_zero/spec_оркестратора.md: phase 2 starts only when this exits 0.
# Reads files only. Usage (repo root): bash packages/backend/scripts/zero-sandbox/gate.sh [evidence dir]
set -u
R="docs/идеи/интеграция_в_zero/результат"
W="${1:-data/mvp-load/integration-zero/2026-11-24}"
fail=0
check() { if eval "$2"; then echo "пройдено: $1"; else echo "НЕ ПРОЙДЕНО: $1"; fail=1; fi; }
zero() { python3 -c "import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if d.get('level')==2 and d.get('control')==0 and d.get('differences')==0 else 1)" "$1"; }

check "уровень 2 = 0 (последний прогон исполнителя)" "zero '$W/tidy/level2_summary.json'"
check "уровень 2 = 0 (воспроизведён проверяющим с нуля)" "zero '$W/verify/level2_final/summary.json'"
total=$(ls "$R"/journal/I-*.md | wc -l | tr -d ' ')
audited=$(grep -l '^## Аудит' "$R"/journal/I-*.md | wc -l | tr -d ' ')
check "у каждой записи журнала есть вердикт ($audited из $total)" "[ '$total' = '$audited' ]"
rejected=$(for f in "$R"/journal/I-*.md; do sed -n '/^## Аудит/,$p' "$f" | head -4 | grep -l -i 'отклонено' >/dev/null && echo "$f"; done | wc -l | tr -d ' ')
check "открытых «отклонено» нет ($rejected)" "[ '$rejected' = '0' ]"
check "финальный аудит plan.md — «принято»" "grep -q 'план стоит как \*\*«принято»\*\*' '$R/final_audit.md'"
blocking=$(grep -c -i 'Блокирует §14.3?\*\* Да' "$R/questions_owner.md")
check "вопросов владельцу, блокирующих §14.3, нет ($blocking)" "[ '$blocking' = '0' ]"
check "умолчания §12 записаны как принятые" "grep -q -i 'принят' '$R/questions_owner.md'"
[ "$fail" = 0 ] && echo "ГЕЙТ §14.1 ПРОЙДЕН" || echo "ГЕЙТ §14.1 НЕ ПРОЙДЕН"
exit $fail
