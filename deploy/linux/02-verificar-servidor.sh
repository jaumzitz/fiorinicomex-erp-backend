#!/usr/bin/env bash
# Confere o resultado de 01-preparar-servidor.sh. Só lê; não muda nada.
# Uso: sudo bash 02-verificar-servidor.sh <usuario-admin>
USUARIO="${1:-}"
[[ -n "$USUARIO" ]] || { echo "Uso: $0 <usuario-admin>"; exit 1; }
FALHAS=0
ok()  { printf '  [ok]    %s\n' "$1"; }
mal() { printf '  [FALHA] %s\n' "$1"; FALHAS=$((FALHAS+1)); }
teste() { local d="$1"; shift; if "$@" &>/dev/null; then ok "$d"; else mal "$d"; fi; }

SSHD="$(sshd -T 2>/dev/null)"
echo "Sistema"
. /etc/os-release; echo "  $PRETTY_NAME"
teste "fuso America/Sao_Paulo" test "$(timedatectl show -p Timezone --value)" = "America/Sao_Paulo"
teste "sincronização de hora (chrony)" systemctl is-active --quiet chrony
teste "swap ativo" bash -c 'swapon --show | grep -q .'
teste "atualizações automáticas ligadas" grep -q 'Unattended-Upgrade "1"' /etc/apt/apt.conf.d/20auto-upgrades

echo "SSH (valores em vigor)"
teste "root não entra" grep -qi '^permitrootlogin no' <<<"$SSHD"
teste "senha desligada" grep -qi '^passwordauthentication no' <<<"$SSHD"
teste "só $USUARIO (e deploy, se criado) entram" grep -qiE "^allowusers ($USUARIO( deploy)?|deploy $USUARIO)\$" <<<"$SSHD"
teste "chave do $USUARIO instalada" test -s "/home/$USUARIO/.ssh/authorized_keys"

echo "Rede"
teste "ufw ativo" bash -c 'ufw status | grep -q "Status: active"'
PORTAS="$(ss -H -tln | awk '{print $4}' | grep -vE '^(127\.|\[::1\]|\[fe80)' | sed 's/.*://' | sort -un | tr '\n' ' ')"
echo "  portas escutando fora do loopback: ${PORTAS:-nenhuma}"
teste "fail2ban ativo" systemctl is-active --quiet fail2ban
teste "jail sshd ligada" bash -c 'fail2ban-client status | grep -q sshd'

echo
if [[ $FALHAS -eq 0 ]]; then echo "Tudo certo."; else echo "$FALHAS verificação(ões) falharam."; exit 1; fi
