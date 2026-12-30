#!/usr/bin/env bash
# Entrega 4, passo 1. Prepara /srv/netuno e gera o .env com segredos aleatórios.
# Roda como root (sudo), depois das entregas 1 a 3, a partir de deploy/app/.
# Não imprime segredo algum. Idempotente: não sobrescreve um .env existente.
#
# Uso: sudo bash 05-preparar-pasta.sh
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Rode como root (sudo)."; exit 1; }
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RAIZ_DEPLOY="$(dirname "$AQUI")"
D=/srv/netuno

# O usuário "deploy" (06-criar-usuario-deploy.sh) é o dono da pasta.
id deploy &>/dev/null || { echo "Rode antes o 06-criar-usuario-deploy.sh."; exit 1; }

install -d -m 755 -o deploy -g deploy "$D" "$D/banco" "$D/front"
install -d -m 700 -o deploy -g deploy "$D/backups"
# Anexos: dono = uid 1000 (usuário "node" da imagem da API), só ele acessa.
install -d -m 700 -o 1000 -g 1000 "$D/anexos"

install -m 644 -o deploy -g deploy "$AQUI/compose.yml" "$D/compose.yml"
install -m 644 -o deploy -g deploy "$RAIZ_DEPLOY/caddy/Caddyfile" "$D/Caddyfile"
install -m 644 -o deploy -g deploy "$AQUI/banco/10-preparar.sh" "$AQUI/banco/preparar-banco-producao.sql" "$D/banco/"
install -m 755 -o deploy -g deploy "$AQUI/deploy.sh" "$AQUI/backup-banco.sh" "$D/"

if [[ -e "$D/.env" ]]; then
  echo ".env já existe: não foi alterado."
else
  aleatorio() { openssl rand -hex 24; }
  segredo() { openssl rand -base64 48 | tr '+/' '-_' | tr -d '=\n'; }
  umask 077
  while IFS= read -r linha; do
    case "$linha" in
      *=@@GERAR@@) printf '%s=%s\n' "${linha%%=*}" "$(aleatorio)" ;;
      *=@@SEGREDO@@) printf '%s=%s\n' "${linha%%=*}" "$(segredo)" ;;
      *) printf '%s\n' "$linha" ;;
    esac
  done < "$AQUI/env.exemplo" > "$D/.env"
  chown deploy:deploy "$D/.env"; chmod 600 "$D/.env"
  echo ".env criado (chmod 600)."
fi
echo
echo "Falta, no servidor: editar $D/.env (EMAIL_ACME, SMTP_USUARIO, SMTP_SENHA,"
echo "SMTP_REMETENTE_ENDERECO) e GUARDAR BETTER_AUTH_SECRET e as senhas num gerenciador"
echo "de senhas, fora do servidor. Edite com:  sudo -u deploy nano $D/.env"
