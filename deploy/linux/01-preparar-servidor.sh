#!/usr/bin/env bash
# Netuno ERP, Etapa 5, entrega 1: Linux.
# Roda UMA vez, como root, num Ubuntu Server LTS recém-instalado (24.04 ou 26.04).
# É idempotente: pode ser repetido sem estragar nada.
#
# Uso:
#   sudo bash 01-preparar-servidor.sh <usuario-admin> '<chave-publica-ssh>'
#
# A chave é a PÚBLICA (começa com ssh-ed25519). Nunca passe a privada.
# O script NÃO reinicia o SSH: veja o passo 3 em deploy/linux/LEIA-ME.md.
set -euo pipefail

USUARIO="${1:-}"
CHAVE="${2:-}"
SWAP_GB=2
FUSO="America/Sao_Paulo"

[[ $EUID -eq 0 ]] || { echo "Rode como root (sudo)."; exit 1; }
[[ -n "$USUARIO" && -n "$CHAVE" ]] || { echo "Uso: $0 <usuario-admin> '<chave-publica>'"; exit 1; }
[[ "$USUARIO" =~ ^[a-z][a-z0-9_-]{1,30}$ && "$USUARIO" != "root" ]] || { echo "Nome de usuário inválido."; exit 1; }
[[ "$CHAVE" =~ ^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp[0-9]+|sk-ssh-ed25519@openssh.com)\  ]] \
  || { echo "Isto não parece uma chave PÚBLICA SSH."; exit 1; }
. /etc/os-release
[[ "$ID" == "ubuntu" ]] || { echo "Feito para Ubuntu; este é $ID."; exit 1; }

export DEBIAN_FRONTEND=noninteractive
etapa() { echo; echo "==> $*"; }

etapa "Atualizando pacotes"
apt-get update -q
apt-get -y -q upgrade
apt-get -y -q install ufw fail2ban unattended-upgrades apt-listchanges \
  chrony curl ca-certificates gnupg logrotate needrestart

etapa "Fuso horário: $FUSO"
timedatectl set-timezone "$FUSO"

etapa "Usuário administrador: $USUARIO (sem senha, só chave SSH)"
if ! id "$USUARIO" &>/dev/null; then
  adduser --disabled-password --gecos "" "$USUARIO"
fi
usermod -aG sudo "$USUARIO"
# Sem senha definida, o sudo precisa de NOPASSWD. O acesso já exige a chave SSH.
echo "$USUARIO ALL=(ALL) NOPASSWD:ALL" > "/etc/sudoers.d/90-$USUARIO"
chmod 440 "/etc/sudoers.d/90-$USUARIO"
visudo -cf "/etc/sudoers.d/90-$USUARIO" >/dev/null
install -d -m 700 -o "$USUARIO" -g "$USUARIO" "/home/$USUARIO/.ssh"
AK="/home/$USUARIO/.ssh/authorized_keys"
touch "$AK"
grep -qxF "$CHAVE" "$AK" || echo "$CHAVE" >> "$AK"
chown "$USUARIO:$USUARIO" "$AK"
chmod 600 "$AK"

etapa "SSH: só chave, sem root (arquivo novo; reinício fica para você)"
# "10-" vem antes do 50-cloud-init.conf; no sshd vale a primeira ocorrência.
cat > /etc/ssh/sshd_config.d/10-netuno.conf <<EOF
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AuthenticationMethods publickey
MaxAuthTries 3
LoginGraceTime 30
X11Forwarding no
AllowUsers $USUARIO
EOF
sshd -t
echo "Configuração do SSH válida. Ainda NÃO aplicada."

etapa "Firewall (ufw): só 22, 80 e 443"
ufw default deny incoming
ufw default allow outgoing
ufw limit 22/tcp comment 'ssh'
ufw allow 80/tcp comment 'http (certificado)'
ufw allow 443/tcp comment 'https'
ufw --force enable

etapa "fail2ban: proteção do SSH"
cat > /etc/fail2ban/jail.d/netuno.local <<'EOF'
[DEFAULT]
bantime  = 1h
findtime = 10m
maxretry = 4
backend  = systemd

[sshd]
enabled = true
EOF
systemctl enable --now fail2ban
systemctl restart fail2ban

etapa "Atualizações automáticas de segurança (reinício às 04:00, se preciso)"
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
cat > /etc/apt/apt.conf.d/52netuno-unattended <<'EOF'
Unattended-Upgrade::Remove-Unused-Kernel-Packages "true";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-WithUsers "false";
Unattended-Upgrade::Automatic-Reboot-Time "04:00";
EOF
# needrestart: reinicia serviços sozinho, sem perguntar.
mkdir -p /etc/needrestart/conf.d
echo "\$nrconf{restart} = 'a';" > /etc/needrestart/conf.d/90-netuno.conf

etapa "Swap de ${SWAP_GB} GB"
if ! swapon --show | grep -q .; then
  fallocate -l "${SWAP_GB}G" /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
cat > /etc/sysctl.d/60-netuno.conf <<'EOF'
vm.swappiness = 10
net.ipv4.conf.all.rp_filter = 1
net.ipv4.conf.default.rp_filter = 1
net.ipv4.tcp_syncookies = 1
net.ipv4.conf.all.accept_redirects = 0
net.ipv4.conf.all.send_redirects = 0
net.ipv6.conf.all.accept_redirects = 0
EOF
sysctl --system >/dev/null

etapa "Rotação de logs (journald limitado)"
mkdir -p /etc/systemd/journald.conf.d
cat > /etc/systemd/journald.conf.d/netuno.conf <<'EOF'
[Journal]
SystemMaxUse=500M
MaxRetentionSec=30day
EOF
systemctl restart systemd-journald

etapa "Pastas do sistema"
install -d -m 755 /srv/netuno

echo
echo "Pronto. Falta aplicar o SSH (LEIA-ME.md, passo 3). Não feche esta sessão."
