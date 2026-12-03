#!/usr/bin/env bash
# Бенчмарк «широкая таблица PostgreSQL против одной таблицы ядра p2n (квартет q)».
# Одна команда:   N=1000000 ./run.sh
# С настоящим ядром (метаданные по REST + сверка GET объекта):   CORE_DIR=/путь/к/собранному/ядру N=1000000 ./run.sh
# Параметры (переменные окружения): см. README.md, раздел «Параметры прогона».
set -euo pipefail
cd "$(dirname "$0")"

N="${N:-1000000}"            # число транзакций
SEED="${SEED:-42}"           # зерно генератора и подбора параметров
K="${K:-64}"                 # наборов параметров на сценарий
WARM_T="${WARM_T:-3}"        # секунд в одном раунде тёплого прогона
ROUNDS="${ROUNDS:-7}"        # раундов на ячейку поиска (в результат идёт медиана и разброс min/max); не меньше 7
COLD_CYCLES="${COLD_CYCLES:-7}"  # циклов «рестарт + сброс кэша ОС + один запрос» на ячейку
INS_T="${INS_T:-10}"         # секунд на уровень клиентов в одиночных вставках
COPY_TX="${COPY_TX:-100000}" # транзакций в пакетной вставке COPY
SKIP_COLD="${SKIP_COLD:-0}"
LABEL="${LABEL:-local}"      # метка машины в имени каталога результатов
RUN_KIND="${RUN_KIND:-dev}"  # dev — отладочный прогон (в каталоге суффикс -dev, не для публикации); publish — для публикации
export PG_PORT="${PG_PORT:-55432}" CORE_PORT="${CORE_PORT:-58081}"

RUN="results/$(date +%F)-$LABEL$([ "$RUN_KIND" = dev ] && echo -dev)"
RUNC="/results/$(basename "$RUN")"   # тот же каталог внутри контейнера
mkdir -p "$RUN/scripts" "$RUN/plans" "$RUN/fingerprint"
[ "$RUN_KIND" = dev ] && echo "Отладочный прогон: результаты не для публикации." > "$RUN/DEV_RUN_NOT_FOR_PUBLICATION.txt"
if [ "$RUN_KIND" = publish ] && { [ "$ROUNDS" -lt 7 ] || [ "$COLD_CYCLES" -lt 7 ]; }; then echo "для RUN_KIND=publish нужно ROUNDS>=7 и COLD_CYCLES>=7"; exit 1; fi
exec > >(tee -a "$RUN/run.log") 2>&1

dc()   { docker compose "$@"; }
psq()  { dc exec -T pg psql -U bench -d p2n -v ON_ERROR_STOP=1 -q "$@"; }
psqa() { psq -At "$@"; }
now()  { date +%s.%N; }
log()  { echo "[$(date +%H:%M:%S)] $*"; }
wait_pg() { until dc exec -T pg pg_isready -U bench -d p2n -q >/dev/null 2>&1; do sleep 1; done; }
drop_caches() { docker run --rm --privileged alpine sh -c 'sync; echo 3 > /proc/sys/vm/drop_caches'; }
cold_restart() { dc stop -t 60 pg >/dev/null; drop_caches; dc start pg >/dev/null; wait_pg; }
pgb()  { dc exec -T pg bash /bench/scripts/pgb.sh "$@"; }

[ "${SKIP_LOAD:-0}" = 1 ] || echo "cfg,stage,seconds,detail" > "$RUN/build.csv"
timed() { # timed <cfg> <этап> <детали> <команда...>
  local cfg="$1" stage="$2" detail="$3"; shift 3
  local t0 t1; t0=$(now); "$@"; t1=$(now)
  printf '%s,%s,%.2f,%s\n' "$cfg" "$stage" "$(echo "$t1 - $t0" | bc -l)" "$detail" >> "$RUN/build.csv"
}

# ---------------------------------------------------------------- 1. сервис и база
log "PostgreSQL: запуск"
dc up -d --wait pg
dc restart pg >/dev/null; wait_pg   # подхватить postgresql.conf после первого создания тома
dc exec -T pg psql -U bench -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='p2n'" | grep -q 1 \
  || dc exec -T pg psql -U bench -d postgres -qc "CREATE DATABASE p2n"
psq -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements" -c "CREATE EXTENSION IF NOT EXISTS pg_trgm"

if [ "${SKIP_LOAD:-0}" = 1 ]; then
  # продолжение прерванного прогона: данные и гейты 1-2 уже сделаны (результаты в каталоге прогона)
  log "SKIP_LOAD=1: пропуск метаданных, загрузки и гейтов 1-2"
  psq -f /bench/sql/load_q.sql -f /bench/sql/gate.sql -f /bench/sql/queries.sql -f /bench/sql/inserts.sql >/dev/null
  DEC=$(cat "$RUN/gate_decode.json")
  if grep -q "расхождений 0" "$RUN/gate_rest.txt" 2>/dev/null; then CORE_MODE=core; else CORE_MODE=snapshot; fi
else
# ---------------------------------------------------------------- 2. метаданные q
if [ -n "${CORE_DIR:-}" ]; then
  log "Метаданные: настоящее ядро (CORE_DIR=$CORE_DIR), термины и реквизиты по REST"
  export CORE_DIR
  dc --profile core up -d core
  for _ in $(seq 1 60); do curl -sf "http://127.0.0.1:$CORE_PORT/health" >/dev/null && break; sleep 1; done
  bash scripts/meta_core.sh
  CORE_MODE=core
else
  log "Метаданные: снимок meta/tx_meta.sql (ядро не запускается)"
  psq -c "DROP SCHEMA IF EXISTS tx CASCADE"
  psq -f /bench/sql/core_q.sql
  psq -f /bench/meta/tx_meta.sql >/dev/null
  CORE_MODE=snapshot
fi
psq -f /bench/sql/load_q.sql -f /bench/sql/gate.sql -f /bench/sql/queries.sql -f /bench/sql/inserts.sql >/dev/null
psq -c "TRUNCATE public.bench_fields" \
    -c "\\copy public.bench_fields FROM '/bench/meta/fields_ids.tsv' WITH (FORMAT csv, DELIMITER E'\\t', HEADER, NULL '')"
psq -c "SELECT setval('tx.q_id_seq', 20000000000)" >/dev/null

# ---------------------------------------------------------------- 3. данные: tx_wide, затем q из tx_wide
log "Генерация tx_wide: n=$N seed=$SEED"
psq -c "DROP TABLE IF EXISTS public.tx_wide CASCADE"
psq -v skip_indexes=1 -f /bench/sql/wide.sql
timed wide generate "n=$N" psq -v n="$N" -v seed="$SEED" -f /bench/sql/gen.sql

log "Загрузка q из tx_wide (кодек ядра)"
psq -c "DROP INDEX IF EXISTS tx.tx_tval_idx, tx.tx_upt_idx, tx.tx_val_trgm_idx, tx.tx_q_up_t_id_idx"
timed q load_rows "из tx_wide кодеком ядра, индексы сняты" psqa -c "SELECT public.bench_load_q(100000)"
log "Индексы"
timed q build_indexes "core_q.sql (btree по значению, (up,t), trgm GIN)" psq -f /bench/sql/core_q.sql
timed wide build_indexes "btree на каждую колонку" psq -f /bench/sql/wide.sql
psq -c "VACUUM (ANALYZE) public.tx_wide" -c "VACUUM (ANALYZE) tx.q"

# ---------------------------------------------------------------- 4. гейты корректности
log "Гейт 1: декодирование q против tx_wide (5000 транзакций, все поля)"
DEC=$(psqa -c "SELECT public.bench_decode_check(5000)")
echo "$DEC" > "$RUN/gate_decode.json"
[ "$DEC" = "{}" ] || { echo "ГЕЙТ НЕ ПРОЙДЕН: расхождения декодирования: $DEC"; exit 1; }
if [ "$CORE_MODE" = core ]; then
  log "Гейт 2: GET объекта через REST ядра против tx_wide (20 транзакций)"
  bash scripts/gate_rest.sh 20 | tee "$RUN/gate_rest.txt"
  timeout 90 docker compose --profile core stop -t 5 core >/dev/null 2>&1 || log "ядро не остановилось штатно — продолжаем (оно не участвует в замерах)"
else
  echo "пропущен: ядро не запускалось (CORE_DIR не задан)" > "$RUN/gate_rest.txt"
fi
fi   # SKIP_LOAD

log "Сценарии и параметры (k=$K)"
timed both scenarios "подбор параметров по данным" psq -v kcount="$K" -v seed="$SEED" -f /bench/sql/scenarios.sql
log "Гейт 3: одинаковое число найденных строк у wide и q (3 набора параметров на сценарий)"
BAD=$(psqa -c "SELECT count(*) FROM public.bench_check_counts(3)")
psq -c "\\copy (SELECT * FROM public.bench_check_counts(3)) TO '$RUNC/gate_counts_mismatch.csv' CSV HEADER"
[ "$BAD" = 0 ] || { echo "ГЕЙТ НЕ ПРОЙДЕН: $BAD несовпадений числа строк (gate_counts_mismatch.csv)"; exit 1; }
echo "{\"decode\": $DEC, \"rest\": \"$(tail -n 1 "$RUN/gate_rest.txt" | tr -d '"')\", \"count_mismatches\": $BAD}" > "$RUN/gates.json"

psq -c "\\copy (SELECT s.scen, s.grp, s.sel, min(p.n) AS n_min, percentile_disc(0.5) WITHIN GROUP (ORDER BY p.n) AS n_median, max(p.n) AS n_max, (SELECT count(*) FROM public.tx_wide) AS rows_total FROM public.bench_scen s JOIN public.bench_params p USING (scen) GROUP BY s.scen, s.grp, s.sel, s.ord ORDER BY s.ord) TO '$RUNC/selectivity.csv' CSV HEADER"

# ---------------------------------------------------------------- 5. размеры
sizes() { # sizes <cfg>
  psq -At -F, -c "
    SELECT '$1', 'wide', 'heap', pg_relation_size('public.tx_wide') UNION ALL
    SELECT '$1', 'wide', 'indexes', pg_indexes_size('public.tx_wide') UNION ALL
    SELECT '$1', 'wide', 'total', pg_total_relation_size('public.tx_wide') UNION ALL
    SELECT '$1', 'q', 'heap', pg_relation_size('tx.q') UNION ALL
    SELECT '$1', 'q', 'indexes', pg_indexes_size('tx.q') UNION ALL
    SELECT '$1', 'q', 'total', pg_total_relation_size('tx.q') UNION ALL
    SELECT '$1', 'wide', 'index:' || indexrelname, pg_relation_size(indexrelid) FROM pg_stat_user_indexes WHERE relname = 'tx_wide' UNION ALL
    SELECT '$1', 'q', 'index:' || indexrelname, pg_relation_size(indexrelid) FROM pg_stat_user_indexes WHERE relname = 'q' AND schemaname = 'tx' UNION ALL
    SELECT '$1', 'wide', 'rows', count(*) FROM public.tx_wide UNION ALL
    SELECT '$1', 'q', 'rows', count(*) FROM tx.q UNION ALL
    SELECT '$1', 'q', 'rows_dictionary_objects', count(*) FROM tx.q WHERE id >= 1000000000 AND id < 10000000000 UNION ALL
    SELECT '$1', 'q', 'rows_transaction_values', count(*) FROM tx.q WHERE id >= 20000000000" >> "$RUN/sizes.csv"
}
echo "cfg,object,kind,value" > "$RUN/sizes.csv"
log "Размеры (q без индекса (up,t,id))"
sizes base

# ---------------------------------------------------------------- 6. поиск
log "Генерация скриптов pgbench"
mapfile -t SCENS < <(psqa -c "SELECT scen FROM public.bench_scen ORDER BY ord")
for s in "${SCENS[@]}"; do
  for side in wide q; do
    for mode in ids full; do
      psqa -c "SELECT public.bench_script('$s', '$side', '$mode', $K)" > "$RUN/scripts/${side}_${mode}_${s}.sql"
    done
  done
done
for side in wide q; do psqa -c "SELECT public.bench_insert_script('$side')" > "$RUN/scripts/insert_${side}.sql"; done

mapfile -t UNITS < <(psqa -F'|' -c "SELECT CASE WHEN grp LIKE 'combo%' THEN grp ELSE scen END, min(grp), min(sel), string_agg(scen, ' ' ORDER BY ord), min(ord) FROM public.bench_scen GROUP BY 1 ORDER BY min(ord)")
HDR="cfg,unit,group,sel,mode,state,clients,cycle,n,tps,mean_ms,p50_ms,p95_ms,p99_ms,max_ms,rc"
echo "$HDR" > "$RUN/search_warm_rounds.csv"
echo "$HDR" > "$RUN/search_cold_rounds.csv"

# Каждая ячейка поиска = медиана ROUNDS раундов (и разброс min/max). Раунды чередуются по сценариям,
# чтобы дрейф шума хоста приходился на все ячейки поровну.
search_cfg() { # search_cfg <cfg> <side>
  local cfg="$1" side="$2" u unit grp sel scens ord s files mode r c
  log "Поиск: $cfg (тёплый, $ROUNDS раундов по ${WARM_T} с)"
  for u in "${UNITS[@]}"; do   # прогрев
    IFS='|' read -r unit grp sel scens ord <<<"$u"
    files=(); for s in $scens; do files+=(-f "$RUNC/scripts/${side}_ids_${s}.sql"); done
    pgb x 1 "-T 2" "${files[@]}" >/dev/null 2>&1 || true
  done
  for r in $(seq 1 "$ROUNDS"); do
    for u in "${UNITS[@]}"; do
      IFS='|' read -r unit grp sel scens ord <<<"$u"
      for mode in ids full; do
        files=(); for s in $scens; do files+=(-f "$RUNC/scripts/${side}_${mode}_${s}.sql"); done
        row=$(pgb "$cfg,$unit,$grp,$sel,$mode,warm,1,$r" 1 "-T $WARM_T" "${files[@]}")
        echo "$row" >> "$RUN/search_warm_rounds.csv"
      done
    done
  done
  # планы (EXPLAIN ANALYZE, k=1) — для разбора
  for s in "${SCENS[@]}"; do
    sqltxt=$(psqa -c "SELECT public.bench_instantiate('$s', '$side', 'ids', 1)")
    psq -c "EXPLAIN (ANALYZE, BUFFERS) $sqltxt" > "$RUN/plans/${cfg}_${s}.txt" 2>&1 || true
  done
  if [ "$SKIP_COLD" != 1 ]; then
    log "Поиск: $cfg (холодный: $COLD_CYCLES циклов; рестарт PostgreSQL + сброс кэша ОС перед каждым запросом)"
    for c in $(seq 1 "$COLD_CYCLES"); do
      for u in "${UNITS[@]}"; do
        IFS='|' read -r unit grp sel scens ord <<<"$u"
        files=(); for s in $scens; do files+=(-f "$RUNC/scripts/${side}_ids_${s}.sql"); done
        cold_restart
        row=$(pgb "$cfg,$unit,$grp,$sel,ids,cold,1,$c" 1 "-t 1" "${files[@]}")
        echo "$row" >> "$RUN/search_cold_rounds.csv"
      done
    done
  fi
}

search_cfg wide wide
search_cfg q_base q

log "Индекс (up, t, id) — вариант q_hint"
timed q_hint build_index "(up, t, id)" psq -f /bench/sql/core_q_hint_index.sql
psq -c "VACUUM (ANALYZE) tx.q"
sizes hint
search_cfg q_hint q

log "Свод раундов: медиана и разброс"
bash scripts/aggregate.sh "$RUN/search_warm_rounds.csv" > "$RUN/search_warm.csv"
[ "$SKIP_COLD" = 1 ] || bash scripts/aggregate.sh "$RUN/search_cold_rounds.csv" > "$RUN/search_cold.csv"

# ---------------------------------------------------------------- 7. вставка
WCOLS=$(psqa -c "SELECT string_agg(quote_ident(name), ', ' ORDER BY pos) FROM public.bench_fields WHERE kind <> 'txn'")
M=$((10000000000 + COPY_TX))
echo "cfg,method,rows,seconds,rows_per_sec" > "$RUN/insert_copy.csv"
echo "$HDR" > "$RUN/insert_single.csv"

cleanup_inserts() {
  psq -c "DELETE FROM public.tx_wide WHERE id >= 60000000000" \
      -c "DELETE FROM tx.q WHERE id >= 60000000000 OR up >= 60000000000"
  psq -c "VACUUM (ANALYZE) public.tx_wide" -c "VACUUM (ANALYZE) tx.q"
  psq -c "SELECT setval('public.bench_ins_seq', 100000000000, false)" >/dev/null
}

log "Файлы для COPY ($COPY_TX транзакций, номера сдвинуты)"
psq -c "COPY (SELECT id + 50000000000, tx_no, $WCOLS FROM public.tx_wide WHERE id <= $M) TO '/tmp/copy_wide.dat'"
psq -c "COPY (SELECT CASE WHEN s.id < 20000000000 THEN s.id + 50000000000 ELSE s.id + 90000000000 END,
                     CASE WHEN s.up = 1 THEN 1 ELSE s.up + 50000000000 END, s.t, s.val
              FROM tx.q s WHERE s.id BETWEEN 10000000001 AND $M OR s.up BETWEEN 10000000001 AND $M) TO '/tmp/copy_q.dat'"

copy_one() { # copy_one <cfg> <таблица> <файл> <метка>
  local t0 t1 rows
  psq -c "CHECKPOINT"
  t0=$(now); psq -c "COPY $2 FROM '$3'"; t1=$(now)
  rows=$(dc exec -T pg bash -c "wc -l < $3" | tr -d '\r')
  printf '%s,COPY,%s,%.2f,%.0f\n' "$1" "$rows" "$(echo "$t1 - $t0" | bc -l)" "$(echo "$rows / ($t1 - $t0)" | bc -l)" >> "$RUN/insert_copy.csv"
}
insert_cfg() { # insert_cfg <cfg> <side> <таблица> <файл>
  local cfg="$1" side="$2" tbl="$3" file="$4" c
  log "Вставка: $cfg (COPY)"
  copy_one "$cfg" "$tbl" "$file" copy
  cleanup_inserts
  log "Вставка: $cfg (одиночные INSERT, клиенты 1/4/16/32)"
  for c in 1 4 16 32; do
    psq -c "CHECKPOINT"
    row=$(pgb "$cfg,insert,single,mixed,single,warm,$c,0" "$c" "-T $INS_T" -f "$RUNC/scripts/insert_${side}.sql" -D n_rows="$N")
    echo "$row" >> "$RUN/insert_single.csv"
  done
  cleanup_inserts
}
insert_cfg wide wide public.tx_wide /tmp/copy_wide.dat
insert_cfg q_hint q tx.q /tmp/copy_q.dat
psq -c "DROP INDEX IF EXISTS tx.tx_q_up_t_id_idx"
insert_cfg q_base q tx.q /tmp/copy_q.dat

# ---------------------------------------------------------------- 8. отпечаток
log "Отпечаток окружения"
FP="$RUN/fingerprint"
lscpu > "$FP/lscpu.txt" 2>&1 || true
free -m > "$FP/free.txt" 2>&1 || true
uname -a > "$FP/uname.txt" 2>&1 || true
docker version --format '{{.Server.Version}}' > "$FP/docker_version.txt" 2>&1 || true
dc images --format json > "$FP/compose_images.json" 2>&1 || true
docker inspect --format '{{index .RepoDigests 0}}' "$(dc images -q pg | head -1)" > "$FP/pg_image_digest.txt" 2>&1 || true
grep -o 'postgres:16@sha256:[0-9a-f]*' docker-compose.yml | head -1 >> "$FP/pg_image_digest.txt"
psqa -c "SELECT version()" > "$FP/pg_version.txt"
psq -c "\\copy (SELECT name, setting, unit, source FROM pg_settings ORDER BY name) TO '$RUNC/fingerprint/pg_settings.csv' CSV HEADER"
cp meta/core_commit.txt "$FP/core_commit.txt"
cat > "$RUN/params.json" <<JSON
{"n": $N, "seed": $SEED, "k": $K, "warm_seconds": $WARM_T, "cold_cycles": $COLD_CYCLES,
 "rounds": $ROUNDS, "insert_seconds": $INS_T, "run_kind": "$RUN_KIND", "copy_transactions": $COPY_TX, "metadata_mode": "$CORE_MODE",
 "core_commit": "$(tr -d '\n' < meta/core_commit.txt)", "date": "$(date -u +%FT%TZ)"}
JSON
log "Готово: $RUN"
