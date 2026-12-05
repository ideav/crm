#!/bin/sh
# Запуск SET-запроса базы Интеграма по крону (issue #5850, docs/api-queue-tz.md §3.1).
#   integram-report-cron.sh <база> <запрос> <файл с токеном>
# Токен — машинного пользователя с грантом READ только на запрос. Ядро требует _xsrf
# для confirmed=1, поэтому вызов в два шага: xsrf, затем POST. Вывод — одна строка
# журнала: время, длительность, ответ ядра (обрезан до 500 знаков).
# crontab -u www-root:
#   */5 * * * * flock -n /tmp/cron_<база>_<запрос>.lock /var/www/www-root/data/cron/integram-report-cron.sh <база> <запрос> /var/www/www-root/data/cron/<база>.token >> /var/www/www-root/data/logs/<база>_cron.log 2>&1
set -u
DB=$1; REP=$2; TOK=$(tr -d '\r\n' < "$3")
HOST=${INTEGRAM_HOST:-https://ideav.ru}
T0=$(date +%s)
X=$(curl -s -m 20 -H "X-Authorization: $TOK" "$HOST/$DB/xsrf?JSON" | grep -o '"_xsrf":"[0-9a-f]*' | cut -d'"' -f4)
if [ -z "$X" ]; then
  echo "$(date '+%F %T') $DB/$REP xsrf FAIL"; exit 1
fi
R=$(curl -s -m 240 -X POST -H "X-Authorization: $TOK" -d "confirmed=1&_xsrf=$X" "$HOST/$DB/report/$REP?JSON_KV")
echo "$(date '+%F %T') $DB/$REP $(( $(date +%s) - T0 ))s $(printf '%s' "$R" | tr -d '\n' | cut -c1-500)"
