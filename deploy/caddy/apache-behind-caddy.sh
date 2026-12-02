#!/bin/sh
# Apache за Caddy (#5573, docs/custom-domain.md). Идемпотентно:
#   - в apache2.conf ровно две строки Listen: 127.0.0.1:8080 и 127.0.0.1:8443 https (на месте первой
#     прежней); Listen 80/443, Listen <IP>:<порт> и дубли, которые дописывает ispmanager, убираются;
#   - вхосты ispmanager <публичный IP>:80/443/8080/8443 → 127.0.0.1:8080/8443;
#   - mod_remoteip: адрес клиента из X-Forwarded-For от Caddy;
#   - пересборка /etc/caddy/sites.caddy, configtest, reload обоих;
#   - Apache лежит, а конфиг годный — поднять (#5871).
# Без аргументов — применить (и ничего не делать, если уже применено и сайты не менялись).
# Режим --guard (cron раз в минуту): то же, но молча, если правок нет. ispmanager при правке сайта в
# панели переписывает вхост и apache2.conf — сторож возвращает их за Caddy.
set -eu
IP=${APACHE_PUBLIC_IP:-192.168.0.74}
AP=${APACHE_DIR:-/etc/apache2}
CONF=$AP/apache2.conf
VH=$AP/vhosts
DIR=$(dirname "$0")
changed=0
say() { logger -t apache-behind-caddy "$1"; [ "${MODE:-}" = "--guard" ] || echo "$1"; }
MODE=${1:-}

want='Listen 127.0.0.1:8080
Listen 127.0.0.1:8443 https'
if [ "$(grep -E '^[[:space:]]*Listen[[:space:]]' "$CONF" || true)" != "$want" ]; then
	tmp=$(mktemp)
	awk -v want="$want" '
		/^[[:space:]]*Listen[[:space:]]/ { if (!done) { print want; done = 1 } next }
		{ print }
		END { if (!done) print want }' "$CONF" > "$tmp"
	cat "$tmp" > "$CONF"
	rm -f "$tmp"
	changed=1
fi
if grep -rlqE "<VirtualHost $IP:(80|443|8080|8443)>" "$VH"; then
	grep -rlE "<VirtualHost $IP:(80|443|8080|8443)>" "$VH" | xargs sed -i -E "s/<VirtualHost $IP:(80|8080)>/<VirtualHost 127.0.0.1:8080>/; s/<VirtualHost $IP:(443|8443)>/<VirtualHost 127.0.0.1:8443>/"
	changed=1
fi
if [ ! -f "$AP/conf-enabled/remoteip-caddy.conf" ]; then
	cat > "$AP/conf-available/remoteip-caddy.conf" <<'EOF'
# #5573: Apache за Caddy — адрес клиента из X-Forwarded-For только от локального Caddy.
RemoteIPHeader X-Forwarded-For
RemoteIPInternalProxy 127.0.0.1
EOF
	a2enmod -q remoteip >/dev/null
	a2enconf -q remoteip-caddy >/dev/null
	changed=1
fi

# Сайты: пересобрать sites.caddy и сравнить с текущим.
OUT=${OUT:-/etc/caddy/sites.caddy}
old=$(cat "$OUT" 2>/dev/null || true)
VHOSTS=$VH OUT=$OUT sh "$DIR/sites.sh" >/dev/null 2>&1 || { logger -t apache-behind-caddy "sites.sh failed, sites.caddy kept"; echo "sites.sh failed" >&2; exit 1; }
[ "$old" = "$(cat "$OUT")" ] || changed=1

if [ "$changed" = 0 ]; then
	if systemctl is-active --quiet apache2; then
		[ "$MODE" = "--guard" ] || echo "nothing to do"
		exit 0
	fi
	apache2ctl configtest || { say "apache2 down, configtest failed — not started"; exit 1; }
	systemctl restart apache2
	say "apache2 was down — started (#5871)"
	exit 0
fi
apache2ctl configtest || { say "configtest failed after rewrite — apache2 not reloaded"; exit 1; }
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
if systemctl is-active --quiet apache2; then
	systemctl reload apache2 || systemctl restart apache2
else
	systemctl restart apache2
fi
systemctl reload caddy 2>/dev/null || true
say "applied (#5573)"
