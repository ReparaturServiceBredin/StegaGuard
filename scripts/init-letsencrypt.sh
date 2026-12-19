#!/usr/bin/env bash
# Erstmaliges Let's-Encrypt-Zertifikat für APP_DOMAIN holen und StegaGuard starten.
# Aufruf im Projektordner:  ./scripts/init-letsencrypt.sh
# Testlauf gegen die Let's-Encrypt-Staging-Umgebung:  STAGING=1 ./scripts/init-letsencrypt.sh
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env ] || { echo "Fehler: .env fehlt (cp .env.example .env)"; exit 1; }
set -a; . ./.env; set +a
: "${APP_DOMAIN:?APP_DOMAIN fehlt in .env}"
: "${LETSENCRYPT_EMAIL:?LETSENCRYPT_EMAIL fehlt in .env}"

LIVE="certbot/conf/live/${APP_DOMAIN}"
mkdir -p certbot/conf/live certbot/www

if [ -f "${LIVE}/fullchain.pem" ] && [ ! -f "${LIVE}/DUMMY" ]; then
  echo "Es existiert bereits ein echtes Zertifikat für ${APP_DOMAIN}. Nichts zu tun."
  echo "Starte Dienste …"
  docker compose up -d --build
  exit 0
fi

echo "### 1/4 Vorläufiges (selbstsigniertes) Zertifikat erzeugen, damit Nginx starten kann …"
mkdir -p "${LIVE}"
docker compose run --rm --entrypoint "openssl req -x509 -nodes -newkey rsa:2048 -days 1 \
    -keyout /etc/letsencrypt/live/${APP_DOMAIN}/privkey.pem \
    -out /etc/letsencrypt/live/${APP_DOMAIN}/fullchain.pem -subj /CN=localhost" certbot
touch "${LIVE}/DUMMY"

echo "### 2/4 Datenbank, App und Nginx starten …"
docker compose up -d --build db app nginx

echo "### 3/4 Vorläufiges Zertifikat beiseitelegen und echtes Zertifikat anfordern …"
STAMP="$(date +%s)"
docker compose run --rm --entrypoint "mv /etc/letsencrypt/live/${APP_DOMAIN} /etc/letsencrypt/dummy-${APP_DOMAIN}-${STAMP}" certbot

STAGING_ARG=""
[ "${STAGING:-0}" = "1" ] && STAGING_ARG="--staging"
docker compose run --rm --entrypoint "certbot certonly --webroot -w /var/www/certbot ${STAGING_ARG} \
    --email ${LETSENCRYPT_EMAIL} -d ${APP_DOMAIN} --rsa-key-size 4096 \
    --agree-tos --no-eff-email --non-interactive" certbot

echo "### 4/4 Nginx neu laden und alle Dienste starten …"
docker compose exec nginx nginx -s reload
docker compose up -d
echo
echo "Fertig! StegaGuard ist erreichbar unter: https://${APP_DOMAIN}"
echo "(Der Ordner certbot/conf/dummy-* enthält nur das alte Testzertifikat und kann gelöscht werden.)"
