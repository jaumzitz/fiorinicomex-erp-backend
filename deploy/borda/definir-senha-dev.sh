#!/usr/bin/env bash
# Define (ou troca) o usuário e a senha de acesso ao ambiente de desenvolvimento.
# A senha é lida de forma oculta e só o hash vai para o arquivo. Roda como root.
# Uso: sudo bash definir-senha-dev.sh [usuario]     (padrão: dev)
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Rode como root (sudo)."; exit 1; }
USUARIO="${1:-dev}"
[[ "$USUARIO" =~ ^[a-z][a-z0-9_-]{1,30}$ ]] || { echo "Usuário inválido."; exit 1; }
D=/srv/netuno-borda
TAG="$(grep -m1 '^TAG_CADDY=' "$D/.env" | cut -d= -f2-)"
read -rsp "Senha do ambiente de desenvolvimento (mín. 12 caracteres): " S1; echo
read -rsp "Repita: " S2; echo
[[ "$S1" == "$S2" && ${#S1} -ge 12 ]] || { echo "Senhas diferentes ou curtas demais."; exit 1; }
# O Caddy lê a senha da entrada padrão quando não há terminal (conferir na 1ª vez).
HASH="$(printf '%s\n' "$S1" | docker run --rm -i "caddy:$TAG" caddy hash-password)"
[[ "$HASH" == \$2* ]] || { echo "Não consegui gerar o hash."; exit 1; }
# Grava no mesmo arquivo (mantém o bind mount do contêiner).
printf 'basic_auth {\n\t%s %s\n}\n' "$USUARIO" "$HASH" > "$D/dev-acesso.caddy"
if docker ps --format '{{.Names}}' | grep -q '^netuno-borda-caddy'; then
  docker exec "$(docker ps --format '{{.Names}}' | grep '^netuno-borda-caddy' | head -1)" \
    caddy reload --config /etc/caddy/Caddyfile
fi
echo "Senha do dev definida para o usuário '$USUARIO'."
