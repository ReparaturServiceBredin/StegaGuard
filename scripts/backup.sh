#!/usr/bin/env bash
# Datenbank-Backup (komprimierter SQL-Dump) nach ./backups.
# Aufruf: ./scripts/backup.sh
# Täglich per Cron (03:15 Uhr):
#   15 3 * * * cd /opt/stegaguard && ./scripts/backup.sh >> backups/backup.log 2>&1
# Alte Backups aufräumen (z. B. älter als 30 Tage) – bewusst manuell bzw. per eigenem Cronjob:
#   find /opt/stegaguard/backups -name 'stegaguard-*.sql.gz' -mtime +30 -delete
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
mkdir -p backups
FILE="backups/stegaguard-$(date +%Y%m%d-%H%M%S).sql.gz"
docker compose exec -T db pg_dump -U "${POSTGRES_USER:-stega}" -d "${POSTGRES_DB:-stegaguard}" --clean --if-exists | gzip > "${FILE}"
echo "Backup erstellt: ${FILE} ($(du -h "${FILE}" | cut -f1))"
