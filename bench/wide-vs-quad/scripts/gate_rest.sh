#!/usr/bin/env bash
# Гейт корректности (REST): для N случайных транзакций ответ ядра GET /objects/{id}
# совпадает с tx_wide по всем полям (включая отсутствие NULL-полей).
# Использование: scripts/gate_rest.sh [N=20]   (сервис core запущен; q заполнена)
set -euo pipefail
cd "$(dirname "$0")/.."
N="${1:-20}"
CORE_URL="${CORE_URL:-http://127.0.0.1:${CORE_PORT:-58081}}"
A="$CORE_URL/api/v1/tx"
PSQL="docker compose exec -T pg psql -U bench -d p2n -v ON_ERROR_STOP=1 -q -t -A"
JWT=$(curl -sf -X POST "$A/login" -H 'content-type: application/json' \
  -d '{"user":"tx","password":"benchpass-not-a-secret"}' | jq -r .jwt)
bad=0
for id in $($PSQL -c "SELECT id FROM public.tx_wide ORDER BY hashint8(id # 20261201) LIMIT $N"); do
  want=$($PSQL -c "SELECT public.bench_expected($id)" | jq -S -c .)
  got=$(curl -sf "$A/object/$id" -H "Authorization: Bearer $JWT" | jq -S -c '{val, reqs}')
  if [ "$want" = "$got" ]; then
    echo "id=$id OK ($(echo "$got" | jq '.reqs|length') полей)"
  else
    bad=$((bad+1)); echo "id=$id РАСХОЖДЕНИЕ"
    diff <(echo "$want" | jq -S .) <(echo "$got" | jq -S .) | head -20
  fi
done
echo "gate_rest: проверено $N, расхождений $bad"
[ "$bad" = 0 ]
