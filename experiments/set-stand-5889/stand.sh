#!/usr/bin/env bash
# Стенд характеризации SET/EXECUTE-запросов (issue #5889): MariaDB + два контейнера Apache/mod_php —
# ядро index.php и ядро integram.io/index.php — над одной синтетической базой `setlab`.
# Тесты (experiments/set-stand-5889/*.test.js) ходят в ядра по HTTP и сверяют таблицу до и после.
#
#   bash experiments/set-stand-5889/stand.sh            # поднять, прогнать оба ядра, убрать
#   bash experiments/set-stand-5889/stand.sh up         # поднять и оставить (для итераций)
#   bash experiments/set-stand-5889/stand.sh sync       # переложить код ядер в работающие контейнеры
#   bash experiments/set-stand-5889/stand.sh test       # прогнать тесты на поднятом стенде
#   bash experiments/set-stand-5889/stand.sh down       # убрать контейнеры и сеть
# Переменные: STAND_CORES="main io" (какие ядра гонять), STAND_TESTS="<файлы>" (по умолчанию все),
#   STAND_MAIN_PORT / STAND_IO_PORT (порты на 127.0.0.1; по умолчанию — первые свободные от 18591),
#   STAND_DB_IMAGE (по умолчанию mariadb:11.4), STAND_ID (суффикс имён контейнеров; по умолчанию из PID).
# Нужны docker и node 20+. Описание — docs/set-characterization-stand.md.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
# Изоляция прогонов (#5901): каждый прогон получает свой суффикс STAND_ID в именах контейнеров
# и сети и свободные порты — два параллельных прогона (две сессии или worktree) не гасят контейнеры
# друг друга. `up` запоминает свои SID и порты в state-файле (на репозиторий, в /tmp): `test`,
# `sync` и `down` в другом процессе подхватывают их. Явный STAND_ID фиксирует имена напрямую;
# база изолируется вместе с контейнером MariaDB.
STAND_STATE=/tmp/set5889-$(printf %s "$ROOT" | md5sum | cut -c1-8).env
if [[ -n ${STAND_ID:-} ]]; then
    SID=$STAND_ID
elif [[ -f $STAND_STATE ]]; then
    # shellcheck disable=SC1090
    source "$STAND_STATE"
else
    SID=p$$
fi
NET=set5889-$SID-net
DB=set5889-$SID-db
IMAGE=${STAND_IMAGE:-set5889-php}
DB_IMAGE=${STAND_DB_IMAGE:-mariadb:11.4}
CORES=${STAND_CORES:-main io}
DB_PASS=set5889pass

# Свободный порт на 127.0.0.1 — пробой привязки через node (быстрый отказ EADDRINUSE; /dev/tcp
# в WSL2 на свободных портах виснет: SYN на чужой DNAT молча теряется).
port_free(){ node -e 'const n=require("net");const s=n.createServer();s.once("error",()=>process.exit(1));s.listen(Number(process.argv[1]),"127.0.0.1",()=>{s.close(()=>process.exit(0))})' "$1"; }
free_port(){ local p=$1; while ! port_free "$p"; do p=$((p+1)); done; echo "$p"; }
MAIN_PORT=${STAND_MAIN_PORT:-${MAIN_PORT:-$(free_port 18591)}}
IO_PORT=${STAND_IO_PORT:-${IO_PORT:-$(free_port $((MAIN_PORT + 1)))}}

app_name(){ echo "set5889-$SID-$1"; }
app_port(){ [[ $1 == main ]] && echo "$MAIN_PORT" || echo "$IO_PORT"; }

# sync/test требуют поднятый стенд: без явного STAND_ID и state-файла делать нечего.
need_stand(){
    if [[ -z ${STAND_ID:-} && ! -f $STAND_STATE ]]; then
        echo "стенд не поднят (нет $STAND_STATE): сначала «stand.sh up», или задайте STAND_ID" >&2
        exit 2
    fi
}

down(){
    docker rm -f "$(app_name main)" "$(app_name io)" "$DB" >/dev/null 2>&1 || true
    docker network rm "$NET" >/dev/null 2>&1 || true
    if [[ -f $STAND_STATE ]] && grep -qx "SID=$SID" "$STAND_STATE"; then rm -f "$STAND_STATE"; fi
}

# Код ядра — в контейнер. main: index.php + include/ + templates/ из корня репозитория.
# io: то же, поверх — integram.io/index.php и integram.io/include/ (так ядро выложено на хосте
# integram.io), а connection.php — стендовый.
sync_core(){
    local core=$1 app; app=$(app_name "$1")
    tar -C "$ROOT" --exclude=templates/custom -cf - index.php include templates \
        | docker exec -i "$app" tar -xf - -C /var/www/html
    if [[ $core == io ]]; then
        tar -C "$ROOT/integram.io" -cf - index.php include | docker exec -i "$app" tar -xf - -C /var/www/html
        docker exec -i "$app" sh -c 'cat > /var/www/html/include/connection.php' < "$HERE/io-connection.php"
    fi
    docker exec "$app" mkdir -p /var/www/html/templates/custom/setlab/logs /var/www/html/logs /var/www/html/download/setlab
    tar -C "$HERE/templates" -cf - . | docker exec -i "$app" tar -xf - -C /var/www/html/templates/custom/setlab
    docker exec "$app" chown -R www-data:www-data /var/www/html/templates/custom /var/www/html/logs /var/www/html/download
}

up(){
    down
    # Порты из state-файла могли занять за время простоя — перепроверяем; явные STAND_*_PORT не двигаем.
    if [[ -z ${STAND_MAIN_PORT:-} ]]; then MAIN_PORT=$(free_port "$MAIN_PORT"); fi
    if [[ -z ${STAND_IO_PORT:-} ]]; then IO_PORT=$(free_port $((MAIN_PORT + 1))); fi
    printf 'SID=%s\nMAIN_PORT=%s\nIO_PORT=%s\n' "$SID" "$MAIN_PORT" "$IO_PORT" > "$STAND_STATE"
    docker build -q -t "$IMAGE" "$HERE" >/dev/null
    docker network create "$NET" >/dev/null
    docker run -d --name "$DB" --network "$NET" \
        -e MARIADB_ROOT_PASSWORD="$DB_PASS" -e MARIADB_DATABASE=ideav \
        -e MARIADB_USER=ideav -e MARIADB_PASSWORD="$DB_PASS" "$DB_IMAGE" >/dev/null
    printf 'Жду MariaDB'
    for _ in $(seq 1 60); do
        docker exec "$DB" mariadb -uideav -p"$DB_PASS" ideav -e 'SELECT 1' >/dev/null 2>&1 && break
        printf '.'; sleep 2
    done
    echo ' — готова'
    # Таблицы my/ru/en — штатной загрузкой локальной установки; setlab кладёт сид перед каждым тестом.
    docker exec -i "$DB" mariadb -uideav -p"$DB_PASS" ideav < "$ROOT/docker/mysql/010-integram-bootstrap.sql"
    local core app
    for core in main io; do
        app=$(app_name "$core")
        docker run -d --name "$app" --network "$NET" -p "127.0.0.1:$(app_port "$core"):80" \
            -e INTEGRAM_DB_HOST="$DB" -e INTEGRAM_DB_NAME=ideav \
            -e INTEGRAM_DB_USER=ideav -e INTEGRAM_DB_PASSWORD="$DB_PASS" \
            -e INTEGRAM_MASTER_PASSWORD=master5889 -e INTEGRAM_SALT=salt5889 \
            "$IMAGE" >/dev/null
        docker exec -i "$app" sh -c 'cat > /etc/apache2/sites-available/000-default.conf' < "$ROOT/docker/apache/integram.conf"
        # Ядро integram.io написано с короткими тегами <? (integram.io/include/funcs.php)
        [[ $core == io ]] && docker exec "$app" sh -c 'echo "short_open_tag=On" > /usr/local/etc/php/conf.d/stand.ini'
        sync_core "$core"
        docker exec "$app" apachectl -k graceful >/dev/null 2>&1 || docker restart "$app" >/dev/null
    done
    printf 'Жду ядра'
    for core in main io; do
        for _ in $(seq 1 60); do
            curl -fsS -o /dev/null "http://127.0.0.1:$(app_port "$core")/my/" 2>/dev/null && break
            printf '.'; sleep 1
        done
    done
    echo ' — отвечают'
    echo "стенд set5889-$SID: main 127.0.0.1:$MAIN_PORT, io 127.0.0.1:$IO_PORT (снять: stand.sh down)"
}

run_tests(){
    local core rc=0 files
    if [[ -n "${STAND_TESTS:-}" ]]; then
        # shellcheck disable=SC2206
        files=($STAND_TESTS)
    else
        files=("$HERE"/*.test.js)
    fi
    for core in $CORES; do
        echo "═══ ядро: $core ═══"
        STAND_CORE=$core STAND_URL="http://127.0.0.1:$(app_port "$core")" STAND_DB_CONTAINER=$DB STAND_DB_PASS=$DB_PASS \
            node --test --test-concurrency=1 "${files[@]}" || rc=1
    done
    return $rc
}

case "${1:-run}" in
    up)   up ;;
    sync) need_stand; sync_core main; sync_core io ;;
    test) need_stand; run_tests ;;
    down) down ;;
    run)  trap down EXIT; up; run_tests ;;
    *)    echo "неизвестная команда: $1" >&2; exit 2 ;;
esac
