#!/usr/bin/env bash
# Запуск pgbench ВНУТРИ контейнера pg и печать одной строки CSV со статистикой по журналу транзакций.
# Использование: pgb.sh <префикс-строки-csv> <клиенты> "<-T сек | -t число>" [аргументы pgbench: -f файл ... -D имя=значение]
# Колонки: префикс,n,tps,mean_ms,p50_ms,p95_ms,p99_ms,max_ms,rc
prefix="$1"; clients="$2"; limit="$3"; shift 3
D=/tmp/pl_$$; rm -f "$D".*
# shellcheck disable=SC2086
out=$(pgbench -U bench -d p2n -n -M simple -c "$clients" -j "$clients" $limit -l --log-prefix="$D" "$@" 2>&1); rc=$?
cat "$D".* 2>/dev/null | awk '{print $3}' | sort -n > "$D.lat"
tps=$(printf '%s\n' "$out" | sed -n 's/^tps = \([0-9.]*\).*/\1/p' | head -1)
awk -v p="$prefix" -v tps="${tps:-0}" -v rc="$rc" '
  { a[NR] = $1; s += $1 }
  END {
    n = NR
    if (n == 0) { print p ",0," tps ",,,,," "," rc; exit }
    i50 = int((n * 0.50) + 0.999999); i95 = int((n * 0.95) + 0.999999); i99 = int((n * 0.99) + 0.999999)
    printf "%s,%d,%s,%.3f,%.3f,%.3f,%.3f,%.3f,%d\n", p, n, tps, s / n / 1000, a[i50] / 1000, a[i95] / 1000, a[i99] / 1000, a[n] / 1000, rc
  }' "$D.lat"
if [ "$rc" != 0 ]; then printf '%s\n' "$out" | tail -5 >&2; fi
rm -f "$D".*
