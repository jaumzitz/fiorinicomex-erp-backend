#!/usr/bin/env bash
# Netuno ERP, Etapa 5, entrega 3: Docker Engine e Compose.
# Roda como root (sudo), depois da entrega 1. Idempotente.
# Segue o método "apt repository" de https://docs.docker.com/engine/install/ubuntu/
# (nada de get.docker.com: a própria Docker o restringe a teste/desenvolvimento).
#
# Uso: sudo bash 03-instalar-docker.sh
set -euo pipefail

[[ $EUID -eq 0 ]] || { echo "Rode como root (sudo)."; exit 1; }
. /etc/os-release
[[ "$ID" == "ubuntu" ]] || { echo "Feito para Ubuntu; este é $ID."; exit 1; }
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export DEBIAN_FRONTEND=noninteractive
etapa() { echo; echo "==> $*"; }

etapa "Removendo pacotes não oficiais que conflitam (se houver)"
PACOTES="$(dpkg --get-selections docker.io docker-compose docker-compose-v2 docker-doc \
  docker-buildx podman-docker containerd runc 2>/dev/null | cut -f1 || true)"
[[ -z "$PACOTES" ]] || apt-get -y remove $PACOTES

etapa "Repositório oficial da Docker"
apt-get update -q
apt-get -y -q install ca-certificates curl
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
cat > /etc/apt/sources.list.d/docker.sources <<FONTE
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: ${UBUNTU_CODENAME:-$VERSION_CODENAME}
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
FONTE
apt-get update -q

etapa "Instalando Docker Engine e Compose"
apt-get -y -q install docker-ce docker-ce-cli containerd.io \
  docker-buildx-plugin docker-compose-plugin

etapa "Configuração do daemon (rotação de logs, live-restore)"
install -m 644 "$AQUI/daemon.json" /etc/docker/daemon.json
systemctl enable docker containerd
systemctl restart docker

etapa "Pastas do projeto em /srv/netuno"
install -d -m 755 /srv/netuno
install -d -m 755 /srv/netuno/front      # build do front, lido pelo Caddy
install -d -m 700 /srv/netuno/backups    # dumps do banco
# /srv/netuno/anexos e /srv/netuno/.env são criados na entrega 4 (dono = usuário
# do container da API; .env com chmod 600).

etapa "Teste"
docker --version
docker compose version
docker run --rm hello-world | head -3
echo
echo "Pronto. Lembrete: só o Caddy pode ter 'ports:' no compose (o Docker ignora o ufw)."
