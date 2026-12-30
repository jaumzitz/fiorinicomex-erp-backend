# Docker (entrega 3)

Instala o Docker Engine e o Compose pelo **repositório oficial da Docker**
(método `apt` de <https://docs.docker.com/engine/install/ubuntu/>, conferido em
2026-12-29; o Ubuntu 26.04 "resolute" é suportado), com rotação de logs e
`live-restore`. O compose da aplicação é a entrega 4; aqui ficam as regras que
ele precisa seguir.

## Passos (no servidor, depois da entrega 1)

```bash
sudo bash 03-instalar-docker.sh
sudo bash 04-verificar-docker.sh
```

O primeiro instala, copia [daemon.json](daemon.json) para `/etc/docker/`, cria
`/srv/netuno/front` e `/srv/netuno/backups` e roda `hello-world`. O segundo só
confere. Não use `curl get.docker.com | sh`: a própria Docker o limita a teste.

## O que o `daemon.json` faz

| Chave | Efeito |
|---|---|
| `log-driver: json-file`, `max-size 10m`, `max-file 5` | no máximo 50 MB de log por container |
| `live-restore: true` | os containers seguem no ar se o daemon reiniciar (atualização do Docker) |
| `no-new-privileges: true` | processo no container não ganha privilégio por setuid |

## Regras para o compose (entrega 4)

1. **Só o Caddy tem `ports:`** (80 e 443). O Docker publica portas contornando o
   `ufw`; o Postgres e a API ficam só na rede interna do Compose.
2. `restart: unless-stopped` em todos os serviços: depois do reboot noturno de
   atualização (04:00) tudo volta sozinho. Na API, `depends_on` com
   `condition: service_healthy` do Postgres.
3. **Limites de recursos** (KVM 2, 8 GB; sobra para o sistema e o cache):

   | Serviço | `mem_limit` | `cpus` | Observação |
   |---|---|---|---|
   | postgres | 2g | 1.5 | `shared_buffers` 1GB (docs/08, seção 3) |
   | api | 1g | 1.0 | Node; subir se o PDF (Chromium) entrar no mesmo container |
   | caddy | 256m | 0.5 | |

   Valores iniciais, ajustar olhando `docker stats` com uso real.
4. `healthcheck` no Postgres (`pg_isready`) e na API (`/api/saude`).
5. Contêineres sem root onde a imagem permitir; `read_only: true` e `cap_drop:
   [ALL]` no Caddy e na API, com `tmpfs` para o que precisar escrever.
6. Imagens por **tag fixa** (nunca `latest`) e API com Node 22.x mais recente.
7. **PostgreSQL 19:** a imagem oficial declara o volume em
   `/var/lib/postgresql` (a partir da 18) e guarda os dados em
   `/var/lib/postgresql/<versão>/docker`. Monte o volume **em
   `/var/lib/postgresql`**; montar em `.../data` deixa os dados fora do volume e
   eles somem ao recriar o container. Antes de confiar: suba, grave uma linha,
   `docker compose down && up` e confira que ela continua lá. Confirme também que
   a tag `postgres:19` já existe no Docker Hub.
8. Volumes: `/srv/netuno/anexos` (bind, dono = usuário do container da API,
   `0700`), volume nomeado do Postgres, `/srv/netuno/front` somente leitura no
   Caddy, volumes `caddy_data` e `caddy_config` (guardam o certificado: não os
   apague).
9. A API roda com `HOST=0.0.0.0` **dentro** do container (o padrão do código é
   `127.0.0.1`, que o Caddy não alcançaria) e `TRUST_PROXY=true`.

## Observação sobre o usuário de deploy

Quem usa o `docker` equivale a root no servidor. O usuário de deploy da
automação (entrega 4) será separado do administrador e só ele (e o admin, via
`sudo`) mexe no Docker; a chave dele ficará restrita ao comando necessário. Não
adicione contas comuns ao grupo `docker`.

## Manutenção

- Atualizar o Docker: `sudo apt update && sudo apt upgrade` (o repositório oficial
  entra nas atualizações). Com `live-restore` os containers não caem.
- Limpeza de imagens antigas: `docker image prune -a --filter "until=720h"`
  (não use `docker system prune --volumes`: apaga volumes sem uso).
