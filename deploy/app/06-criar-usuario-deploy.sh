#!/usr/bin/env bash
# Entrega 4, passo 0. Cria o usuário "deploy" (sem sudo) usado pelo GitHub Actions
# e para publicar. Está no grupo docker, que EQUIVALE a root no servidor: a chave
# dele deve ser exclusiva, só para isso, e nunca a do administrador.
#
# Uso: sudo bash 06-criar-usuario-deploy.sh '<chave-publica-do-deploy>'
set -euo pipefail
CHAVE="${1:-}"
[[ $EUID -eq 0 ]] || { echo "Rode como root (sudo)."; exit 1; }
[[ "$CHAVE" =~ ^(ssh-ed25519|ecdsa-sha2-nistp[0-9]+)\  ]] || { echo "Passe a chave PÚBLICA (ssh-ed25519 ...)."; exit 1; }
getent group docker >/dev/null || { echo "Instale o Docker antes (entrega 3)."; exit 1; }

id deploy &>/dev/null || adduser --disabled-password --gecos "" deploy
usermod -aG docker deploy
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
# Sem encaminhamento de porta/agente/X11; sem terminal.
LINHA="no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-pty $CHAVE"
touch /home/deploy/.ssh/authorized_keys
grep -qxF "$LINHA" /home/deploy/.ssh/authorized_keys || echo "$LINHA" >> /home/deploy/.ssh/authorized_keys
chown deploy:deploy /home/deploy/.ssh/authorized_keys; chmod 600 /home/deploy/.ssh/authorized_keys

# O SSH só aceita quem está no AllowUsers (entrega 1): inclui o deploy.
ARQ=/etc/ssh/sshd_config.d/10-netuno.conf
if ! grep -E '^AllowUsers .*\bdeploy\b' "$ARQ" >/dev/null; then
  sed -i -E 's/^(AllowUsers .*)$/\1 deploy/' "$ARQ"
fi
sshd -t
echo "Pronto. Aplique com 'systemctl reload ssh' e teste o login do deploy em outra sessão."
