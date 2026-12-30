#!/usr/bin/env bash
# Publica uma versão da API NESTE ambiente (a pasta onde o script está):
# backup, migração, subida e teste de saúde. Roda como "deploy".
#   ./deploy.sh <tag>      publica a tag (a imagem já deve estar no registro)
#   ./deploy.sh --voltar   volta à tag anterior (não desfaz migrações!)
# Se a subida falhar, volta sozinho à tag anterior.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

ARG="${1:-}"
[[ -n "$ARG" ]] || { echo "Uso: $0 <tag> | --voltar"; exit 1; }
docker network inspect netuno_borda >/dev/null 2>&1 \
  || { echo "A rede da borda não existe. Prepare a borda (07-preparar-borda.sh)."; exit 1; }
BACKUP="$(grep -m1 '^BACKUP_ANTES_MIGRAR=' .env | cut -d= -f2-)"
ATUAL="$(cat .tag-atual 2>/dev/null || true)"
ANTERIOR="$(cat .tag-anterior 2>/dev/null || true)"

if [[ "$ARG" == "--voltar" ]]; then
  [[ -n "$ANTERIOR" ]] || { echo "Não há versão anterior registrada."; exit 1; }
  TAG="$ANTERIOR"; MIGRAR=0
else
  TAG="$ARG"; MIGRAR=1
fi
[[ "$TAG" =~ ^[A-Za-z0-9._-]{1,128}$ ]] || { echo "Tag inválida."; exit 1; }

definir_tag() { sed -i -E "s/^TAG_API=.*/TAG_API=$1/" .env; }
# Sobe banco e API e espera os healthchecks (--wait). 0 = saudável.
subir() { docker compose up -d --wait --wait-timeout 120 postgres api; }

echo "==> Baixando imagens ($TAG)"
definir_tag "$TAG"
docker compose pull api postgres
[[ "$MIGRAR" -eq 0 ]] || docker compose --profile ferramentas pull ferramentas

echo "==> Banco no ar"
docker compose up -d --wait --wait-timeout 120 postgres

if [[ "$MIGRAR" -eq 1 ]]; then
  if [[ -n "$ATUAL" && "${BACKUP:-1}" == "1" ]]; then
    echo "==> Backup antes da migração"
    ./backup-banco.sh "pre-$TAG"
  fi
  echo "==> Migrações"
  docker compose --profile ferramentas run --rm -T ferramentas npm run db:migrate
fi

echo "==> Subindo a versão $TAG"
if subir; then
  echo "$TAG" > .tag-atual
  [[ -z "$ATUAL" || "$ATUAL" == "$TAG" ]] || echo "$ATUAL" > .tag-anterior
  echo "Versão $TAG no ar."
else
  echo "FALHA ao subir $TAG."
  if [[ -n "$ATUAL" && "$ATUAL" != "$TAG" ]]; then
    echo "==> Voltando para $ATUAL"
    definir_tag "$ATUAL"
    subir || echo "ATENÇÃO: a versão anterior também não subiu. Veja: docker compose logs api"
  fi
  exit 1
fi
docker image prune -f >/dev/null
