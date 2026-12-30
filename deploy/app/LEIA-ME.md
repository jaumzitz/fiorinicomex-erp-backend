# Publicar o Netuno ERP (desenvolvimento e produção)

## Em uma frase

- Você trabalha na branch **`develop`**. Cada vez que ela recebe um commit
  enviado ao GitHub, o sistema **de teste** (desenvolvimento) é atualizado.
- Quando você validou lá, junta a `develop` na **`main`**. Aí o sistema **de
  verdade** (produção) é atualizado.

Tudo roda no **mesmo servidor** da Hostinger (sem custo a mais), mas cada
ambiente é uma "casa" separada:

| | Desenvolvimento | Produção |
|---|---|---|
| Branch | `develop` | `main` |
| Endereço | `dev.netuno.fiorinicomex.com.br` | `netuno.fiorinicomex.com.br` |
| Pasta no servidor | `/srv/netuno-dev` | `/srv/netuno` |
| Banco | próprio (`netuno_dev`), com dados de demonstração | próprio (`netuno`), dados reais |
| Senhas e segredos | só dele | só dela, **diferentes** |
| Anexos | pasta própria | pasta própria |
| E-mail | **não envia**: grava arquivos em `/srv/netuno-dev/emails` | envia de verdade (Google) |
| Acesso | pede usuário e senha antes da tela de login | só o login do sistema |
| Recursos | até ~1,3 GB de RAM | até ~3 GB de RAM |

O dev **não alcança** o banco nem os anexos da produção (cada ambiente tem a sua
rede interna, o seu banco e a sua pasta). Um programa chamado Caddy
("a borda") fica na frente dos dois, recebe a internet e leva cada endereço ao
ambiente certo. Ele mora em `/srv/netuno-borda`, separado, para atualizar o dev
nunca mexer no que atende a produção.

## O dia a dia (depois de tudo configurado)

1. Trabalhe e faça commit na `develop`; envie (`git push`).
2. Espere uns minutos. Em **GitHub > Actions** aparece a execução "Publicar".
   Ela: **(a)** roda os testes, **(b)** monta a versão, **(c)** atualiza o dev.
   Verde = no ar; vermelho = nada mudou no servidor, clique para ver o erro.
3. Abra `https://dev.netuno.fiorinicomex.com.br`, teste.
4. Gostou? Junte a `develop` na `main` (um *pull request* no GitHub, ou
   `git checkout main`, `git merge develop`, `git push`).
5. Aparece outra execução "Publicar", agora para produção. Se você ligou a
   aprovação (recomendado, seção "Aprovação"), o GitHub espera você clicar em
   **Review deployments > Approve**. Depois ela atualiza `netuno.fiorinicomex.com.br`.

Antes de cada atualização o servidor guarda uma cópia do banco de produção, e
se a versão nova não ficar saudável ele **volta sozinho** à anterior.

**Voltar atrás** (por ambiente), no servidor, como `deploy`:

```bash
/srv/netuno-dev/deploy.sh --voltar     # dev
/srv/netuno/deploy.sh --voltar         # produção
```

Para voltar de forma definitiva, desfaça o commit na branch (`git revert`) e
envie: o fluxo normal republica. Atenção: voltar **não desfaz** mudanças no
banco (migrações); por isso elas precisam ser compatíveis com a versão
anterior. Se uma migração for destrutiva, restaura-se a cópia `pre-<versão>`
(entrega 5).

## Configurar pela primeira vez

Só depois das entregas 1 a 3 (servidor, rede e Docker) e do DNS. Faça **na
ordem**, conferindo cada passo. **Nada abaixo foi executado ainda.**

### 1. DNS (você, no painel da Hostinger)

Crie dois registros **A** apontando para o IP do VPS: `netuno` e
`dev.netuno` (o domínio completo fica `dev.netuno.fiorinicomex.com.br`; no
painel o nome do registro é `dev.netuno`). Confira:

```powershell
Resolve-DnsName dev.netuno.fiorinicomex.com.br -Type A
```

### 2. Chave do usuário `deploy`

No seu PowerShell (chave própria, diferente da do administrador):

```powershell
ssh-keygen -t ed25519 -f $HOME\.ssh\netuno_deploy -C "netuno-deploy"
```

Guarde-a como a `netuno_vps` (veja `docs/formatacao-notebook.md`).

### 3. No servidor, como administrador

Com este repositório clonado ou copiado no servidor:

```bash
sudo bash deploy/app/06-criar-usuario-deploy.sh 'ssh-ed25519 AAAA... netuno-deploy'
sudo systemctl reload ssh      # teste o login do deploy em OUTRA sessão antes de fechar a atual
sudo bash deploy/borda/07-preparar-borda.sh
sudo bash deploy/app/05-preparar-pasta.sh prod
sudo bash deploy/app/05-preparar-pasta.sh dev
```

Edite o que falta (cada arquivo só o seu):

```bash
sudo -u deploy nano /srv/netuno-borda/.env   # EMAIL_ACME (e-mail que recebe avisos do certificado)
sudo -u deploy nano /srv/netuno/.env         # SMTP_USUARIO, SMTP_SENHA, SMTP_REMETENTE_ENDERECO
```

Guarde `BETTER_AUTH_SECRET` e as senhas do `.env` **de produção** num
gerenciador de senhas, fora do servidor. O `.env` do dev tem outros valores.

### 4. Senha do ambiente de desenvolvimento

```bash
sudo bash deploy/borda/definir-senha-dev.sh        # usuário "dev"; senha digitada sem aparecer
```

Enquanto não existir senha, o endereço do dev responde "ainda sem senha".

### 5. Subir a borda

```bash
cd /srv/netuno-borda && sudo -u deploy docker compose up -d
```

Para o primeiro teste, descomente `acme_ca` (homologação do Let's Encrypt) no
`/srv/netuno-borda/Caddyfile`; depois apague essa linha e reinicie
(`docker compose restart caddy`).

### 6. GitHub (você, no navegador)

1. **Settings > Environments > New environment**, duas vezes: `development` e
   `production`.
2. Em **cada um**, em *Environment secrets*, crie `VPS_HOST` (IP do servidor),
   `VPS_SSH_KEY` (conteúdo da chave **privada** `netuno_deploy`) e
   `VPS_KNOWN_HOSTS` (rode `ssh-keyscan -t ed25519 IP_DO_VPS`, confira que o IP
   é o seu e cole o resultado).
3. Em `production`, ligue **Required reviewers** e escolha você mesmo (seção
   "Aprovação").
4. Pacote privado: o próprio *workflow* entrega ao servidor um acesso temporário
   para baixar as imagens; você não precisa criar token.

### 7. Primeira publicação, **manual** (liga o automático só depois)

Ainda **sem** a variável `DEPLOY_AUTOMATICO`, o `push` não publica nada.

1. **GitHub > Actions > Publicar > Run workflow**, escolhendo a branch
   `develop` e o ambiente `development`. Acompanhe.
2. No servidor, crie o primeiro administrador do **dev** e carregue a
   demonstração (seção "Dados de demonstração").
3. Teste `https://dev.netuno.fiorinicomex.com.br/api/saude`: deve mostrar
   `{"status":"ok","banco":"ok"}` (peça usuário e senha do dev).
4. Repita com a branch `main` e o ambiente `production`. Em seguida crie o
   administrador de produção e defina o número do próximo PI (seção "Tarefas de
   administração").

### 8. Ligar o disparo automático

Quando os dois primeiros deploys manuais deram certo:

**GitHub > Settings > Secrets and variables > Actions > aba Variables > New
repository variable**: nome `DEPLOY_AUTOMATICO`, valor `true`.

Para desligar de novo, apague a variável ou mude para `false`. Não precisa
editar nenhum arquivo.

## Aprovação antes de produção (recomendada)

Com *Required reviewers* no ambiente `production`, depois do merge na `main` o
GitHub **pára e espera você aprovar** antes de tocar na produção. Custo: um
clique a mais. Benefício: um merge sem querer não derruba o sistema real. Para
quem trabalha sozinho é um "tem certeza?". Você decide; pode ligar e desligar
em Settings > Environments > production.

## Tarefas de administração (sempre por ambiente)

No servidor, como `deploy`, dentro da pasta do ambiente (`/srv/netuno` ou
`/srv/netuno-dev`):

```bash
cd /srv/netuno
docker compose --profile ferramentas run --rm ferramentas npm run admin:criar                    # 1º administrador
docker compose --profile ferramentas run --rm ferramentas npm run pi:definir-proximo -- 1050     # próximo número do PI
docker compose --profile ferramentas run --rm ferramentas npm run admin:resgate -- --totp --senha
docker compose logs -f api                                                                       # ver o que a API diz
```

A senha é pedida sem aparecer na tela; o TOTP se cadastra no primeiro login.
Defina o número do PI **antes do primeiro cadastro real** em produção.

## Dados de demonstração (só no dev)

```bash
cd /srv/netuno-dev
docker compose --profile ferramentas run --rm ferramentas npm run seed:demo
```

O programa só aceita um banco local cujo nome termina em `_dev`; o dev usa
`netuno_dev` e a ferramenta enxerga o banco como "local" (`compose.dev.yml`).
**Não foi testado:** se recusar, o `seed:demo` precisa de um ajuste do
back-end para aceitar o banco `postgres` do ambiente dev; avise a sessão do
back-end. **Nunca** carregue demonstração ou dados reais no ambiente errado:
produção usa `NODE_ENV=production`, que o programa recusa.

E-mails do dev (convites, redefinição de senha) não saem: leia o arquivo mais
recente em `/srv/netuno-dev/emails` (`sudo ls -t`). Nenhum terceiro recebe
mensagem do dev.

## Front-end (outro repositório)

Só depois que a autenticação real estiver integrada (o login mock aceita
qualquer senha). Faça `npm run build` no repositório do front e envie com:

```powershell
powershell -File ..\fiorinicomex-erp-backend\deploy\app\publicar-front.ps1 -Servidor IP -Ambiente dev
```

Use `-Ambiente prod` para a produção. A versão anterior do front fica em
`front.antigo`. Mais adiante, o repositório do front ganha o mesmo fluxo por
branch.

## O que cada peça é (para consulta)

| Arquivo | Para quê |
|---|---|
| [`/Dockerfile`](../../Dockerfile) | duas imagens: `api` (enxuta) e `ferramentas` (migração, administração) |
| `compose.yml` | um ambiente: Postgres 19 e API. O mesmo arquivo serve a dev e prod |
| `compose.dev.yml` | só do dev: e-mail em arquivo, ferramentas |
| `env.prod.exemplo`, `env.dev.exemplo` | modelos dos `.env`; o `05` gera com segredos aleatórios |
| `banco/` | cria as roles e o banco na primeira subida do Postgres |
| `06-criar-usuario-deploy.sh` | usuário `deploy`, sem sudo |
| `05-preparar-pasta.sh` | pasta e `.env` de um ambiente |
| `deploy.sh` | backup (produção), migração, subida, teste de saúde, volta sozinho se falhar |
| `backup-banco.sh` | `pg_dump` do ambiente (a agenda é da entrega 5) |
| `../borda/` | Caddy único, senha do dev, rede compartilhada |
| [`/.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml) | a automação |

## Segurança do desenho

- A internet só chega ao Caddy (portas 80 e 443). Banco e ferramentas ficam em
  rede interna **sem saída para a internet**; a API alcança o Caddy e o SMTP
  pela rede `netuno_borda`.
- Cada serviço recebe só as variáveis de que precisa: a API não tem a senha
  do migrador nem a do superusuário.
- API e Caddy com sistema de arquivos somente leitura, sem privilégios extras.
- `deploy` roda Docker, o que equivale a administrador do servidor: a chave
  dele é exclusiva e só vive nos segredos do GitHub e no seu cofre.
- O dev e a produção estão na mesma rede `netuno_borda` (é por onde o Caddy as
  alcança). Elas conseguem se "enxergar" pela rede, mas cada banco só aceita a
  senha do seu ambiente e fica fora dessa rede.
- Limites de recursos (KVM 2, 8 GB): produção Postgres 2 GB + API 1 GB; dev
  Postgres 768 MB + API 512 MB; Caddy 256 MB. Soma ~4,5 GB, sobra ~3,5 GB para
  o sistema. O dev tem CPU menor (0,75 + 0,5) para nunca tirar da produção.

## Conferências e armadilhas

- **Testes no GitHub:** o job sobe um Postgres 19 descartável e roda `npm test`.
  É a parte mais provável de precisar de ajuste na 1ª execução (versão da
  imagem, variáveis); olhe o log se ficar vermelho.
- **Volume do Postgres:** montado em `/var/lib/postgresql`. Teste: grave uma
  linha, `docker compose down && docker compose up -d`, confira que ela existe.
- **Versões fixas:** confirme no Docker Hub que `postgres:19` e `caddy:2`
  existem e fixe a menor versão; o mesmo para o Node (`NODE_IMAGEM` no
  Dockerfile) e para as *actions* do workflow (`@v4`, `@v6`).
- **Senha do banco depois de criado:** o script de `banco/` só roda com volume
  vazio. Trocar a senha no `.env` não muda a do banco: use `ALTER ROLE` como
  superusuário (`docker compose exec postgres psql -U postgres`).
- **SMTP:** confirme a porta 587 de saída (produção). A API exige SMTP em produção.
- **Hash da senha do dev:** o `definir-senha-dev.sh` passa a senha por entrada
  padrão ao `caddy hash-password`; se na primeira vez ele reclamar, gere o
  hash com `docker run --rm -it caddy:2 caddy hash-password` e escreva o
  arquivo `/srv/netuno-borda/dev-acesso.caddy` com um bloco `basic_auth`.
- **Chromium para PDF** (numerário) ainda não existe; quando entrar, a imagem e
  o limite de memória da API mudam.
