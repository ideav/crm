#!/usr/bin/env bash
# Регрессионный прогон SET/EXECUTE-запросов корпуса старым и новым ядром (issue #5902).
# Описание и результаты — docs/set-regress-5902.md. Запускать в WSL/Linux с docker и node 20+.
#
#   bash experiments/set-regress-5902/regress.sh --old <sha> --new <путь к дереву> --data <каталог>
#        [--corpus <corpus.json>] [--expected <ожидаемые.tsv>] [--out <results.jsonl>] [--limit N] [--hashes <файл>] [--resume] [--keep]
#   bash experiments/set-regress-5902/regress.sh down      # убрать контейнеры (том с базами остаётся)
#   bash experiments/set-regress-5902/regress.sh purge     # убрать и том с базами
#
# Каталог данных (вне репозитория — данные клиентские): corpus.json (set-census-5889.js --emit-corpus),
# dump/<ideav|io>/<схема>.<база>.sql.gz (fetch.js dump), sizes.json; сюда же пишутся state.json,
# результаты и worktree старого ядра core-<sha>. Ожидаемые расхождения — TSV «хэш запроса<TAB>причина».
#
# Контейнеры set5902-db (MySQL 8.0 — движок ideav.ru; SET5902_DB_IMAGE=mariadb:… для MariaDB; том set5902-dbdata-<клиент>), set5902-old и set5902-new (Apache + mod_php,
# образ стенда #5897) — только во внутренней сети set5902-net (--internal): CURL, почта и обратные
# вызовы ядра наружу не выходят. Снаружи к ядрам ведут только шлюзы set5902-gw-old/-new (socat,
# порт на 127.0.0.1). Схема базы выбирается заголовком X-Set5902-Db (SetEnvIf → INTEGRAM_DB_NAME,
# его читает include/connection.php ядра) — код ядра не меняется.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
NET=set5902-net
DB=set5902-db

IMAGE=set5902-php
DB_IMAGE=${SET5902_DB_IMAGE:-mysql:8.0}
# Клиент в контейнере БД и том данных — по движку образа
if [[ $DB_IMAGE == mariadb* ]]; then DB_CLI=mariadb; else DB_CLI=mysql; fi
VOL=set5902-dbdata-$DB_CLI
GW_IMAGE=${SET5902_GW_IMAGE:-alpine/socat}
DB_PASS=set5902pass
export SET5902_DB=$DB SET5902_DB_PASS=$DB_PASS SET5902_DB_CLI=$DB_CLI
dbq(){ docker exec -e MYSQL_PWD="$DB_PASS" -i "$DB" "$DB_CLI" -uroot "$@"; }

OLD="" NEW="" DATA="" CORPUS="" EXPECTED="" OUT="" LIMIT="" HASHES="" RESUME="" KEEP="" CMD=run
while [[ $# -gt 0 ]]; do
    case $1 in
        --old) OLD=$2; shift 2 ;;
        --new) NEW=$2; shift 2 ;;
        --data) DATA=$2; shift 2 ;;
        --corpus) CORPUS=$2; shift 2 ;;
        --expected) EXPECTED=$2; shift 2 ;;
        --out) OUT=$2; shift 2 ;;
        --limit) LIMIT=$2; shift 2 ;;
        --hashes) HASHES=$2; shift 2 ;;
        --resume) RESUME=--resume; shift ;;
        --keep) KEEP=1; shift ;;
        down|purge|run) CMD=$1; shift ;;
        *) echo "неизвестный аргумент: $1" >&2; exit 2 ;;
    esac
done

down(){
    docker rm -f set5902-old set5902-new set5902-gw-old set5902-gw-new "$DB" >/dev/null 2>&1 || true
    docker network rm "$NET" >/dev/null 2>&1 || true
}
case $CMD in
    down) down; exit 0 ;;
    purge) down; docker volume rm "$VOL" >/dev/null 2>&1 || true; exit 0 ;;
esac

[[ -n $OLD && -n $NEW && -n $DATA ]] || { echo "нужны --old <sha> --new <путь> --data <каталог>" >&2; exit 2; }
DATA=$(cd "$DATA" && pwd)
NEW=$(cd "$NEW" && pwd)
CORPUS=${CORPUS:-$DATA/corpus.json}
EXPECTED=${EXPECTED:-$DATA/expected.tsv}
OUT=${OUT:-$DATA/results-$OLD-vs-$(basename "$NEW").jsonl}

# Порт на 127.0.0.1 свободен? Проба bind-ом: в WSL2 /dev/tcp на свободном порту виснет.
port_free(){ node -e 'const n=require("net");const s=n.createServer();s.once("error",()=>process.exit(1));s.listen(+process.argv[1],"127.0.0.1",()=>s.close(()=>process.exit(0)))' "$1"; }
free_port(){ local p=$1; while ! port_free "$p"; do p=$((p+1)); done; echo "$p"; }

# Старое ядро — git worktree на SHA (в WSL над репозиторием Windows — через git.exe)
old_tree(){
    local dir=$DATA/core-$OLD
    if [[ ! -f $dir/index.php ]]; then
        if git -C "$ROOT" rev-parse --git-dir >/dev/null 2>&1; then
            git -C "$ROOT" worktree add --detach "$dir" "$OLD" >&2
        else
            git.exe -C "$(wslpath -w "$ROOT")" worktree add --detach "$(wslpath -w "$dir")" "$OLD" >&2
        fi
    fi
    echo "$dir"
}

sync_core(){  # $1 контейнер, $2 дерево ядра
    tar -C "$2" --exclude=templates/custom -cf - index.php include templates | docker exec -i "$1" tar -xf - -C /var/www/html
    docker exec "$1" mkdir -p /var/www/html/templates/custom /var/www/html/logs /var/www/html/download
    docker exec "$1" chown -R www-data:www-data /var/www/html/templates/custom /var/www/html/logs /var/www/html/download
}

up(){
    down
    docker build -q -t "$IMAGE" "$ROOT/experiments/set-stand-5889" >/dev/null
    docker network create --internal "$NET" >/dev/null
    # sql_mode и кодировка сервера — от сервера корпуса (sizes.json, fetch.js sizes); серверов в корпусе
    # должно быть с одинаковыми настройками, иначе берутся настройки первого
    local cfg mode cs coll
    cfg=$(node -e 'const s=require(process.argv[1]),c=require(process.argv[2]);const v=s.servers[c.servers[0]]||{};console.log([v.sqlMode||"",v.charset||"utf8mb4",v.collation||"utf8mb4_general_ci"].join(" "))' "$DATA/sizes.json" "$CORPUS")
    read -r mode cs coll <<<"$cfg"
    local opts=(--sql-mode="$mode" --innodb-buffer-pool-size=1G --max-allowed-packet=1G
        --character-set-server="$cs" --collation-server="$coll")
    # MySQL 8: AUTO_INCREMENT в information_schema без кеша — по нему сверяется откат
    [[ $DB_CLI == mysql ]] && opts+=(--information-schema-stats-expiry=0 --skip-log-bin --default-authentication-plugin=mysql_native_password)
    docker volume create "$VOL" >/dev/null
    docker run -d --name "$DB" --network "$NET" -v "$VOL:/var/lib/mysql" \
        -e MYSQL_ROOT_PASSWORD="$DB_PASS" -e MARIADB_ROOT_PASSWORD="$DB_PASS" "$DB_IMAGE" "${opts[@]}" >/dev/null
    printf 'Жду %s' "$DB_IMAGE"
    for _ in $(seq 1 120); do
        dbq -h127.0.0.1 -e 'SELECT 1' >/dev/null 2>&1 && break  # по TCP: временный сервер инициализации слушает только сокет
        printf '.'; sleep 2
    done
    echo ' — готова'
    dbq -N -B -e 'SELECT VERSION(), @@sql_mode, @@character_set_server'
    local which tree app
    for which in old new; do
        app=set5902-$which
        [[ $which == old ]] && tree=$(old_tree) || tree=$NEW
        docker run -d --name "$app" --network "$NET" \
            -e INTEGRAM_DB_HOST="$DB" -e INTEGRAM_DB_USER=root -e INTEGRAM_DB_PASSWORD="$DB_PASS" \
            -e INTEGRAM_MASTER_PASSWORD=master5902 -e INTEGRAM_SALT=salt5902 -e INTEGRAM_SMTP_HOST=127.0.0.1 \
            "$IMAGE" >/dev/null
        docker exec -i "$app" sh -c 'cat > /etc/apache2/sites-available/000-default.conf' < "$ROOT/docker/apache/integram.conf"
        echo 'SetEnvIf X-Set5902-Db "^([A-Za-z0-9_]+)$" INTEGRAM_DB_NAME=$1' \
            | docker exec -i "$app" sh -c 'cat > /etc/apache2/conf-enabled/set5902.conf'
        sync_core "$app" "$tree"
        docker exec "$app" apachectl -k graceful >/dev/null 2>&1 || docker restart "$app" >/dev/null
        echo "$app: $(git -C "$tree" rev-parse --short HEAD 2>/dev/null || git.exe -C "$(wslpath -w "$tree")" rev-parse --short HEAD) ($tree)"
    done
    OLD_PORT=$(free_port "${SET5902_PORT:-18602}")
    NEW_PORT=$(free_port $((OLD_PORT + 1)))
    for which in old new; do
        local port=$OLD_PORT; [[ $which == new ]] && port=$NEW_PORT
        docker run -d --name "set5902-gw-$which" -p "127.0.0.1:$port:8080" "$GW_IMAGE" \
            tcp-listen:8080,fork,reuseaddr "tcp:set5902-$which:80" >/dev/null
        docker network connect "$NET" "set5902-gw-$which"
    done
    printf 'Жду ядра'
    for port in $OLD_PORT $NEW_PORT; do
        for _ in $(seq 1 60); do
            curl -s -o /dev/null "http://127.0.0.1:$port/" 2>/dev/null && break
            printf '.'; sleep 1
        done
    done
    echo ' — отвечают'
    # Наружу ядра не выходят: внутренняя сеть без маршрута
    if docker exec set5902-new curl -s -m 5 -o /dev/null https://example.com 2>/dev/null; then
        echo 'ОШИБКА: контейнер ядра выходит в интернет' >&2; exit 1
    fi
}

# Загрузка дампов: схема <ideav|io>__<схема>, таблица один раз (метка _l5902)
load(){
    local f tag schema base db
    for f in "$DATA"/dump/*/*.sql.gz; do
        [[ -e $f ]] || continue
        tag=$(basename "$(dirname "$f")"); base=$(basename "$f" .sql.gz); schema=${base%%.*}; base=${base#*.}
        db=${tag}__$schema
        dbq -e "CREATE DATABASE IF NOT EXISTS \`$db\`; CREATE TABLE IF NOT EXISTS \`$db\`._l5902 (base VARCHAR(64) PRIMARY KEY);"
        if [[ $(dbq -N -B -e "SELECT COUNT(*) FROM \`$db\`._l5902 WHERE base='$base'") == 1 ]]; then continue; fi
        echo "загрузка $db.$base ($(du -h "$f" | cut -f1))"
        gzip -dc "$f" | docker exec -e MYSQL_PWD="$DB_PASS" -i "$DB" "$DB_CLI" -uroot --max-allowed-packet=1G "$db"
        dbq -e "INSERT INTO \`$db\`._l5902 VALUES ('$base')"
    done
}

[[ -n $KEEP ]] || trap down EXIT
up
load
node "$HERE/run.js" prepare --corpus "$CORPUS" --data "$DATA"
node "$HERE/run.js" run --corpus "$CORPUS" --data "$DATA" --old "http://127.0.0.1:$OLD_PORT" --new "http://127.0.0.1:$NEW_PORT" \
    --out "$OUT" --expected "$EXPECTED" ${LIMIT:+--limit "$LIMIT"} ${HASHES:+--hashes "$HASHES"} $RESUME
node "$HERE/run.js" report --corpus "$CORPUS" --out "$OUT"
