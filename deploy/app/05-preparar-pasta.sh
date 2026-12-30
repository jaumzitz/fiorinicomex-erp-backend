#!/usr/bin/env bash
# Entrega 4, passo 1. Prepara a pasta de UM ambiente e gera o .env dele com
# segredos aleatórios (cada ambiente recebe os seus; nunca compartilham). Roda
# como root (sudo), depois do 06 e do 07, a partir de deploy/app/.
# Não imprime segredo algum. Idempotente: não sobrescreve um .env existente.
#
# Uso: sudo bash 05-preparar-pasta.sh prod     (pasta /srv/netuno)
#      sudo bash 05-preparar-pasta.sh dev      (pasta /srv/netuno-dev)
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Rode como root (sudo)."; exit 1; }
AMB="${1:-}"
case "$AMB" in
  prod) D=/srv/netuno;     MODELO=env.prod.exemplo ;;
  dev)  D=/srv/netuno-dev; MODELO=env.dev.exemplo ;;
  *) echo "Uso: $0 prod|dev"; exit 1 ;;
esac
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
id deploy &>/dev/null || { echo "Rode antes o 06-criar-usuario-deploy.sh."; exit 1; }

install -d -m 755 -o deploy -g deploy "$D" "$D/banco" "$D/front"
install -d -m 700 -o deploy -g deploy "$D/backups"
# Anexos (e, no dev, e-mails): dono = uid 1000 (usuário "node" da imagem), só ele acessa.
install -d -m 700 -o 1000 -g 1000 "$D/anexos"
[[ "$AMB" == dev ]] && install -d -m 700 -o 1000 -g 1000 "$D/emails"

install -m 644 -o deploy -g deploy "$AQUI/compose.yml" "$D/compose.yml"
[[ "$AMB" == dev ]] && install -m 644 -o deploy -g deploy "$AQUI/compose.dev.yml" "$D/compose.dev.yml"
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
  done < "$AQUI/$MODELO" > "$D/.env"
  chown deploy:deploy "$D/.env"; chmod 600 "$D/.env"
  echo ".env criado em $D (chmod 600)."
fi
echo
if [[ "$AMB" == prod ]]; then
  echo "Edite $D/.env (SMTP_USUARIO, SMTP_SENHA, SMTP_REMETENTE_ENDERECO) com:  sudo -u deploy nano $D/.env"
  echo "GUARDE BETTER_AUTH_SECRET e as senhas num gerenciador de senhas, FORA do servidor."
else
  echo "O dev não precisa de SMTP. Os segredos dele são só dele; guardar fora do servidor é opcional."
fi
