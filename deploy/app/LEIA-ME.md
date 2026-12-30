# Implantação da aplicação (entrega 4)

Sobe API, PostgreSQL 19 e Caddy com Docker Compose, aplica as migrações, cria o
primeiro administrador e permite voltar à versão anterior. Pressupõe as
entregas 1 a 3 feitas e o DNS de `netuno.` apontando para o VPS.

**Nada disto foi executado ainda** (sem VPS nem Docker nesta máquina). O
primeiro deploy é para ser feito passo a passo, olhando cada saída.

## Arquivos

| Arquivo | Para quê |
|---|---|
| [`/Dockerfile`](../../Dockerfile) | duas imagens: `api` (enxuta) e `ferramentas` (tsx, dbmate, scripts) |
| `compose.yml` | postgres, api, caddy e `ferramentas` (sob demanda) |
| `env.exemplo` | modelo do `/srv/netuno/.env` |
| `banco/` | cria roles e banco na primeira subida do Postgres |
| `06-criar-usuario-deploy.sh` | usuário `deploy`, sem sudo |
| `05-preparar-pasta.sh` | pastas em `/srv/netuno`, `.env` com segredos aleatórios |
| `deploy.sh` | backup, migração, subida, teste de saúde, volta sozinho se falhar |
| `backup-banco.sh` | `pg_dump` em `/srv/netuno/backups` (a agenda é da entrega 5) |
| `publicar-front.ps1` | envia o build do front |
| [`/.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml) | automação, só por disparo manual |

Layout no servidor: `/srv/netuno/{compose.yml, Caddyfile, .env, banco/, front/, anexos/, backups/}`.

## Segurança do desenho

- Só o Caddy publica portas. Postgres e `ferramentas` ficam numa rede **interna
  sem saída para a internet**; a API também está na rede `web` (SMTP e Caddy).
- Cada serviço recebe **só as variáveis de que precisa**: a API não tem a senha
  do migrador nem a do superusuário do banco.
- API e Caddy com sistema de arquivos somente leitura, `cap_drop: ALL`,
  `no-new-privileges`; API como usuário `node`.
- `.env` com `chmod 600`, dono `deploy`. Nenhum script imprime segredo.

## Primeiro deploy (manual)

**A. Chave do deploy** (no seu PowerShell; chave própria, diferente da do admin):

```powershell
ssh-keygen -t ed25519 -f $HOME\.ssh\netuno_deploy -C "netuno-deploy"
```

Inclua `netuno_deploy` na lista de `docs/formatacao-notebook.md`.

**B. No servidor, como admin**, com este repositório clonado ou copiado:

```bash
sudo bash deploy/app/06-criar-usuario-deploy.sh 'ssh-ed25519 AAAA... netuno-deploy'
sudo systemctl reload ssh        # teste o login do deploy em outra sessão
sudo bash deploy/app/05-preparar-pasta.sh
sudo -u deploy nano /srv/netuno/.env   # EMAIL_ACME, SMTP_USUARIO, SMTP_SENHA, SMTP_REMETENTE_ENDERECO
```

Guarde `BETTER_AUTH_SECRET` e as senhas do `.env` num gerenciador de senhas
**fora do servidor** (veja o `.env` você mesmo; ninguém precisa colá-lo no chat).

**C. Imagens.** Rode o workflow **Deploy** (Actions > Run workflow): ele
constrói e publica as duas imagens no GHCR e já tenta o deploy. Para o primeiro
passo ser controlado, prefira antes só construir (ou comente o último passo) e
fazer o deploy à mão. Se o pacote do GHCR for privado, o servidor precisa estar
logado (`docker login ghcr.io` como `deploy`, com token `read:packages` digitado
por você, nunca no chat).

**D. Homologação do certificado.** No `/srv/netuno/Caddyfile`, descomente
`acme_ca` (staging do Let's Encrypt) para o primeiro teste; depois remova e
reinicie o Caddy.

**E. Deploy da API:**

```bash
sudo -u deploy /srv/netuno/deploy.sh <tag>      # a tag é o SHA do commit
```

Na primeira subida o Postgres cria roles e banco (`banco/10-preparar.sh`, só com
volume vazio) e o `deploy.sh` aplica as migrações. **Antes do primeiro cadastro**
defina o próximo número do PI.

**F. Primeiro administrador e número do PI** (interativo, como `deploy`):

```bash
cd /srv/netuno
docker compose --profile ferramentas run --rm ferramentas npm run admin:criar
docker compose --profile ferramentas run --rm ferramentas npm run pi:definir-proximo -- 1050
```

A senha é pedida de forma oculta; o TOTP se cadastra no primeiro login. Recuperar
acesso: `... npm run admin:resgate`.

**G. Teste de saúde:**

```powershell
curl.exe -s https://netuno.fiorinicomex.com.br/api/saude    # {"status":"ok","banco":"ok"}
```

**H. Front.** Só depois da autenticação real integrada ao front (o login mock
aceita qualquer senha). Faça `npm run build` no repositório do front e rode
`publicar-front.ps1 -Servidor IP`. Mudanças que o front precisa estão em
`docs/pendencias-front.md`. Enquanto isso, não publique o front.

## Voltar à versão anterior

```bash
sudo -u deploy /srv/netuno/deploy.sh --voltar
```

O `deploy.sh` também volta sozinho se a nova versão não ficar saudável. **As
migrações não são desfeitas:** elas precisam ser compatíveis com a versão
anterior da API (regra do `docs/08`, seção 9). Se uma migração for destrutiva,
restaure o dump `pre-<tag>` feito pelo `deploy.sh` em `/srv/netuno/backups` (a
restauração e o teste dela são da entrega 5).

## Conferências e armadilhas

- **Volume do Postgres:** montado em `/var/lib/postgresql`. Teste: grave uma
  linha, `docker compose down && docker compose up -d`, confira que ela existe.
- **Tag `postgres:19`:** confirme no Docker Hub que existe e fixe a versão menor.
  Fixe também `TAG_CADDY` e o Node do `Dockerfile` (`NODE_IMAGEM`).
- **Senha do banco depois da criação:** o script de `banco/` só roda com volume
  vazio. Trocar senha no `.env` não muda a do banco: use `ALTER ROLE` como
  superusuário (`docker compose exec postgres psql -U postgres`).
- **SMTP:** de dentro do container, confirme a porta 587 para
  `smtp.gmail.com` antes de contar com convite e recuperação de senha. A API
  exige SMTP em produção e não sobe sem ele.
- **Chromium para PDF** (numerário) ainda não existe; quando entrar, a imagem e
  o `mem_limit` da API mudam.
- **Testes** (`npm test`) precisam de um banco e não rodam no workflow; rode
  localmente antes de disparar o deploy.
- Versões das actions do workflow (`@v4`, `@v6`) são majors comuns: confira as
  atuais e deixe o Dependabot cuidar delas.
