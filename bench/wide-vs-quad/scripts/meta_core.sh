#!/usr/bin/env bash
# Создаёт метаданные q НАСТОЯЩИМ ядром через REST: термин «Транзакция», 56 терминов-атрибутов,
# 56 реквизитов, 8 справочников-целей для ссылок. Результат — meta/fields_ids.tsv
# (номера терминов и строк-реквизитов) и таблица public.bench_fields в базе p2n.
# Требует запущенного сервиса core (docker compose --profile core up -d core).
# Использование: scripts/meta_core.sh
set -euo pipefail
cd "$(dirname "$0")/.."
CORE_URL="${CORE_URL:-http://127.0.0.1:${CORE_PORT:-58081}}"
DB=tx
A="$CORE_URL/api/v1/$DB"
PSQL="docker compose exec -T pg psql -U bench -v ON_ERROR_STOP=1 -q -t -A"

# схема арендатора пересоздаётся с нуля: номера метаданных детерминированы
$PSQL -d p2n -c "DROP SCHEMA IF EXISTS $DB CASCADE"
docker compose exec -T core node dist/db/migrate.js --create "$DB" >/dev/null
docker compose restart core >/dev/null
for _ in $(seq 1 40); do curl -sf "$CORE_URL/health" >/dev/null && break; sleep 1; done

JWT=$(curl -sf -X POST "$A/login" -H 'content-type: application/json' \
  -d "{\"user\":\"$DB\",\"password\":\"benchpass-not-a-secret\"}" | jq -r .jwt)
post() { curl -sf -X POST "$A/$1" -H "Authorization: Bearer $JWT" -H 'content-type: application/json' -d "$2"; }

# базовые типы ядра: 3 CHARS, 4 DATETIME, 9 DATE, 11 BOOLEAN, 13 NUMBER
base_of() { case "$1" in num) echo 13;; date) echo 9;; ts) echo 4;; bool) echo 11;; str) echo 3;; esac; }

TX=$(post terms '{"t":3,"val":"Transaction"}' | jq -r .id)
OUT=meta/fields_ids.tsv
printf 'pos\tname\tkind\tparam\tterm_id\treq_id\ttarget_term\n' > "$OUT"
printf '0\tTransaction\ttxn\t-\t%s\t-\t-\n' "$TX" >> "$OUT"
tail -n +2 meta/fields.tsv | while IFS=$'\t' read -r pos name kind param; do
  if [ "$kind" = ref ]; then
    target=$(post terms "{\"t\":3,\"val\":\"d_${name#r_}\"}" | jq -r .id)
    refterm=$(post references "{\"id\":$target}" | jq -r .id)
    req=$(post requisites "{\"id\":$TX,\"t\":$refterm}" | jq -r .id)
    term=$refterm
  else
    target=-
    term=$(post terms "{\"t\":$(base_of "$kind"),\"val\":\"$name\"}" | jq -r .id)
    req=$(post requisites "{\"id\":$TX,\"t\":$term}" | jq -r .id)
  fi
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$pos" "$name" "$kind" "$param" "$term" "$req" "$target" >> "$OUT"
done
echo "transaction term: $TX" >&2
echo "$TX" > meta/tx_term.txt
wc -l "$OUT" >&2

# Снимок созданных ядром строк метаданных (термины и реквизиты бенчмарка) — для прогона без ядра.
{
  echo "-- Строки метаданных бенчмарка, созданные ядром через REST (scripts/meta_core.sh)."
  echo "-- Применяются к \"tx\".q после sql/core_q.sql, если ядро не запускается."
  $PSQL -d p2n -c "SELECT format('INSERT INTO tx.q (id, up, t, val) VALUES (%s, %s, %s, %L);', id, up, t, CASE WHEN val IS NULL THEN NULL ELSE '\x' || encode(val, 'hex') END) FROM tx.q WHERE id >= $TX ORDER BY id"
  echo "SELECT setval('tx.q_id_seq', 20000000000);"
} > meta/tx_meta.sql
wc -l meta/tx_meta.sql >&2
