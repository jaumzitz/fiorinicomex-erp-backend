#!/usr/bin/env bash
# Dump do banco deste ambiente em ./backups (formato custom, 0600). Retenção: 7 dias.
# A agenda (cron a cada 6 h), o alerta e o teste de restauração são da entrega 5.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
# Lê só o que precisa (o .env tem valores com espaço, que o shell não aceitaria).
DB_NOME="$(grep -m1 '^DB_NOME=' .env | cut -d= -f2-)"
ROTULO="${1:-manual}"
SAIDA="backups/${DB_NOME}-$(date +%Y%m%d-%H%M%S)-${ROTULO}.dump"
umask 077
docker compose exec -T postgres pg_dump -U postgres -Fc "$DB_NOME" > "$SAIDA.tmp"
[[ -s "$SAIDA.tmp" ]] || { rm -f "$SAIDA.tmp"; echo "Dump vazio."; exit 1; }
mv "$SAIDA.tmp" "$SAIDA"
find backups -name '*.dump' -mtime +7 -delete
echo "Backup: $SAIDA"
