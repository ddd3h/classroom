#!/bin/bash
# 使い方: DOMAIN=classroom.example.com sudo -E bash deploy/install-nginx.sh
# 事前に deploy/origin.pem と origin.key（Cloudflare Origin CA 証明書）を置いておく。
set -euo pipefail
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${DOMAIN:?DOMAIN=... を指定してください（例: DOMAIN=classroom.example.com）}"
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "DOMAIN の形式が不正です"; exit 1; }
[ "$(id -u)" = 0 ] || { echo "sudo -E bash で実行してください"; exit 1; }
for f in origin.pem origin.key; do
  [ -s "$SRC/$f" ] || { echo "$SRC/$f がありません（Cloudflare の Origin 証明書を貼り付けてください）"; exit 1; }
done
grep -q "BEGIN CERTIFICATE" "$SRC/origin.pem" || { echo "origin.pem の中身が証明書ではありません"; exit 1; }
grep -q "PRIVATE KEY" "$SRC/origin.key" || { echo "origin.key の中身が秘密鍵ではありません"; exit 1; }

install -d -m 700 /etc/ssl/classroom
install -m 644 "$SRC/origin.pem" /etc/ssl/classroom/origin.pem
install -m 600 "$SRC/origin.key" /etc/ssl/classroom/origin.key
shred -u "$SRC/origin.key" 2>/dev/null || rm -f "$SRC/origin.key"

CONF="/tmp/classroom-nginx-$DOMAIN.conf"
sed "s/__DOMAIN__/$DOMAIN/g" "$SRC/classroom.conf.template" > "$CONF"
install -m 644 "$CONF" "/etc/nginx/sites-available/$DOMAIN"
ln -sfn "/etc/nginx/sites-available/$DOMAIN" "/etc/nginx/sites-enabled/$DOMAIN"
if nginx -t; then
  systemctl reload nginx
  echo "OK: https://$DOMAIN"
else
  rm -f "/etc/nginx/sites-enabled/$DOMAIN"
  echo "nginx 設定エラーのため取り消しました"; exit 1
fi
