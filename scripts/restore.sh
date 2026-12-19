#!/usr/bin/env bash
# Backup einspielen:  ./scripts/restore.sh backups/stegaguard-JJJJMMTT-HHMMSS.sql.gz
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f "${1:-}" ] || { echo "Aufruf: $0 <backup.sql.gz>"; exit 1; }
set -a; . ./.env; set +a
read -rp "ACHTUNG: Die aktuelle Datenbank wird mit dem Backup überschrieben. Fortfahren? (j/N) " a
[ "$a" = "j" ] || exit 0
docker compose stop app
gunzip -c "$1" | docker compose exec -T db psql -q -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-stega}" -d "${POSTGRES_DB:-stegaguard}"
docker compose start app
echo "Backup eingespielt."
