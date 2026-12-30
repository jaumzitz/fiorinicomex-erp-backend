#!/usr/bin/env bash
# Confere a entrega 3. Só lê. Uso: sudo bash 04-verificar-docker.sh
FALHAS=0
ok()  { printf '  [ok]    %s\n' "$1"; }
mal() { printf '  [FALHA] %s\n' "$1"; FALHAS=$((FALHAS+1)); }
teste() { local d="$1"; shift; if "$@" &>/dev/null; then ok "$d"; else mal "$d"; fi; }

teste "docker ativo e habilitado no boot" bash -c 'systemctl is-active --quiet docker && systemctl is-enabled --quiet docker'
teste "docker compose v2 presente" docker compose version
teste "repositório oficial (docker-ce vem de download.docker.com)" bash -c 'apt-cache policy docker-ce | grep -q download.docker.com'
teste "rotação de logs (max-size)" bash -c 'docker info --format "{{json .}}" >/dev/null && grep -q max-size /etc/docker/daemon.json'
teste "live-restore ligado" bash -c 'docker info --format "{{.LiveRestoreEnabled}}" | grep -q true'
teste "pasta /srv/netuno/front" test -d /srv/netuno/front
teste "pasta /srv/netuno/backups (0700)" bash -c '[[ "$(stat -c %a /srv/netuno/backups)" == 700 ]]'
echo "  containers com porta publicada no host (devem ser só o Caddy):"
docker ps --format '    {{.Names}}  {{.Ports}}' | grep -E '0\.0\.0\.0|:::' || echo "    nenhum"
echo
[[ $FALHAS -eq 0 ]] && echo "Tudo certo." || { echo "$FALHAS falha(s)."; exit 1; }
