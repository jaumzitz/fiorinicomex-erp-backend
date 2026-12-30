#!/usr/bin/env bash
# Prepara a borda (Caddy único): pasta, rede compartilhada e arquivos.
# Roda como root (sudo), depois do 06-criar-usuario-deploy.sh, a partir do repositório.
# Uso: sudo bash 07-preparar-borda.sh
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Rode como root (sudo)."; exit 1; }
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
id deploy &>/dev/null || { echo "Rode antes o 06-criar-usuario-deploy.sh."; exit 1; }
D=/srv/netuno-borda

install -d -m 755 -o deploy -g deploy "$D"
install -m 644 -o deploy -g deploy "$AQUI/compose.yml" "$D/compose.yml"
install -m 644 -o deploy -g deploy "$AQUI/Caddyfile" "$D/Caddyfile"
[[ -e "$D/.env" ]] || install -m 600 -o deploy -g deploy "$AQUI/env.exemplo" "$D/.env"
# Enquanto não houver senha, o ambiente de desenvolvimento responde 503 (fecha por padrão).
if [[ ! -e "$D/dev-acesso.caddy" ]]; then
  printf 'handle {\n\trespond "Ambiente de desenvolvimento ainda sem senha definida." 503\n}\n' > "$D/dev-acesso.caddy"
  chown deploy:deploy "$D/dev-acesso.caddy"; chmod 644 "$D/dev-acesso.caddy"
fi
# Pastas de front dos dois ambientes (o Caddy as lê).
install -d -m 755 -o deploy -g deploy /srv/netuno/front /srv/netuno-dev/front
docker network inspect netuno_borda >/dev/null 2>&1 || docker network create netuno_borda >/dev/null
echo "Borda preparada em $D."
echo "Edite o .env (EMAIL_ACME):  sudo -u deploy nano $D/.env"
echo "Depois, defina a senha do dev:  sudo bash $AQUI/definir-senha-dev.sh"
echo "E suba:  cd $D && sudo -u deploy docker compose up -d"
