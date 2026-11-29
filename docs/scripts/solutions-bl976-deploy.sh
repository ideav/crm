#!/bin/sh
# backlogram#976: блок «Демо» на карточках портала «Решения» — запускать ПОСЛЕ мержа PR solutions-demo976.
#
# Шаг 1 — ассеты портала (app.js/app.css, catalog.html/solution.html). Портал «Решения» вне update.conf,
#          выкладка вручную по ssh: download/solutions → download/solutions, templates/solutions →
#          templates/custom/solutions (паттерн crm#5651/#5728). Шлются только файлы этого PR —
#          рукописный дрейф остальных файлов сервера не затирается.
# Шаг 2 — данные карточек (демо-ссылка и учётки в каждой из 34 записей): solutions-bl976-demo.cjs --apply.
#          Пароли читаются ЛОКАЛЬНО из C:/Users/Al/demo-accounts/<база>.txt — в репозитории и на сервере их нет.
#
# Запуск из git-bash: sh C:/Users/Al/crm/docs/scripts/solutions-bl976-deploy.sh
set -e
R=C:/Users/Al/crm
DOCROOT=/var/www/www-root/data/www/ideav.ru
SSH="ssh -o IdentitiesOnly=yes -i ~/.ssh/pub root@92.242.60.37"

git -C "$R" fetch origin
echo "== выкладываем main $(git -C "$R" rev-parse --short origin/main)"

echo '== 1/2: ассеты портала'
git -C "$R" archive origin/main download/solutions/app.js download/solutions/app.css \
  | $SSH "tar -xC $DOCROOT/download/solutions --strip-components=2 --no-same-owner && chown www-root:www-root $DOCROOT/download/solutions/app.js $DOCROOT/download/solutions/app.css"
git -C "$R" archive origin/main templates/solutions/catalog.html templates/solutions/solution.html \
  | $SSH "tar -xC $DOCROOT/templates/custom/solutions --strip-components=2 --no-same-owner && chown www-root:www-root $DOCROOT/templates/custom/solutions/catalog.html $DOCROOT/templates/custom/solutions/solution.html"
echo "   app.js?v=14, app.css?v=11: $(curl -s -o /dev/null -w '%{http_code}' https://ideav.ru/download/solutions/app.js?v=14)"

echo '== 2/2: данные карточек (сначала dry-run БЫЛО/СТАЛО, потом запись)'
SOL_TOKEN=$($SSH "mysql -N ideav -e 'SELECT val FROM solutions WHERE up=463 AND t=125'" | tr -d '\r')
[ -n "$SOL_TOKEN" ] || { echo '!! токен solutions не получен — см. SELECT выше'; exit 1; }
cd "$R" && SOL_TOKEN="$SOL_TOKEN" node docs/scripts/solutions-bl976-demo.cjs --apply

echo '== контроль идемпотентности (должно быть «к записи: 0»):'
SOL_TOKEN="$SOL_TOKEN" node docs/scripts/solutions-bl976-demo.cjs
echo '== готово. Живая проверка: страница решения, например https://ideav.ru/solutions/onboarding — блок «Демо» с учётками.'
