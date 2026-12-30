# Implantação em VPS Hostinger (Fase 2)

**Decidido em 2026-12-21:** a AWS foi descartada por custo. O ERP, o portal, a
API e o banco rodam em **um VPS na Hostinger**, plano **KVM 2** (decidido
2026-12-21). Os demais detalhes são proposta; nada está contratado nem
provisionado.

## 1. Servidor

| Item | Escolha |
|---|---|
| Plano | **KVM 2**: 2 vCPU, 8 GB RAM, 100 GB NVMe |
| Sistema | **Ubuntu Server 26.04 LTS** (suporte até 2031; modelo "Ubuntu puro" da Hostinger, sem painel e sem o modelo com Docker). O 24.04 serve como alternativa. Conferido em 2026-12-29: a Hostinger lista 22.04, 24.04 e 26.04, e o Docker Engine tem repositório oficial para o 26.04. Scripts em `deploy/linux/` |
| Região | Data center no **Brasil** (conferir na contratação) |

Preços vistos em 2026-12-21 na página brasileira da Hostinger (conferir no
checkout; pagamento antecipado de 24 meses):

| Plano | Recursos | Promocional | Renovação |
|---|---|---|---|
| KVM 1 | 1 vCPU, 4 GB, 50 GB | R$ 29,99/mês (R$ 719,76) | R$ 59,99/mês |
| **KVM 2** | 2 vCPU, 8 GB, 100 GB | R$ 43,99/mês (R$ 1.055,76) | R$ 77,99/mês |

O KVM 1 aguenta a carga de poucos usuários. O KVM 2 é recomendado pela folga
quando o Chromium gera o PDF do numerário e para um eventual ambiente de
homologação. O build roda no GitHub Actions, não no servidor.

O WordPress e o domínio que já estão na Hostinger **não são tocados**: o VPS é
separado.

**Decidido em 2026-12-29:** PostgreSQL **19**, em container. E-mail enviado por
uma conta do **Google Workspace** criada para o software (SMTP; a senha de app
fica só no `.env` do servidor).

## 2. Arquitetura

Tudo em Docker Compose, num único host, com **dois ambientes isolados** (decidido em
2026-12-29): desenvolvimento (branch `develop`) e produção (branch `main`), sem custo extra.
Um Caddy único, a "borda", recebe a internet e roteia por nome de domínio.

```
Internet ── 80/443 ──> Caddy "borda" (/srv/netuno-borda): HTTPS automático, headers, front estático
   ├─ netuno.fiorinicomex.com.br      → produção (/srv/netuno):     front + /api → api-prod
   ├─ dev.netuno.fiorinicomex.com.br  → desenvolvimento (/srv/netuno-dev): senha do Caddy,
   │                                     noindex; front + /api → api-dev
   └─ portal.fiorinicomex.com.br      → (futuro) portal

Cada ambiente (projeto Compose próprio): api ──> postgres (rede interna sem saída, sem
porta publicada, volume próprio) e anexos próprios (./anexos). A API também entra na
rede compartilhada "netuno_borda" (apelido api-prod ou api-dev) para o Caddy e para o SMTP.
Segredos, banco e anexos NÃO são compartilhados entre ambientes.
```

O dev usa `NODE_ENV=development` (sem SMTP: os e-mails são gravados em arquivo, nada sai a
terceiros), banco `netuno_dev` com dados de demonstração e limites menores de CPU e memória
(produção tem prioridade). Detalhes e passo a passo: `deploy/app/LEIA-ME.md`.

| Peça | Escolha | Observação |
|---|---|---|
| Proxy e front | **Caddy** | |
| API | **Node LTS + Fastify**, validação com Zod, tipos espelhados do `domain.ts` do front | Imagem com a **última 22.x** (o Node 22.14.0 tem correções de segurança de 2026 pendentes). Reconstruir a imagem a cada release de segurança do Node. |
| Banco | **PostgreSQL 19** em container, volume próprio | |
| Autenticação | **Better Auth** dentro da API (sessão no Postgres, TOTP) | |
| Arquivos | **Disco local**, fora da raiz web, servidos só pela API | |
| PDF | Playwright/Chromium, reaproveitando o HTML do `NumerarioPreview` | |
| E-mail | **SMTP do Google Workspace** (já contratado, confirmar) | |

**Por que Caddy e Fastify** (motivos da escolha; não é regra, é registro):

- **Caddy em vez de Nginx:** obtém e renova o certificado HTTPS sozinho (no Nginx
  seria Certbot mais agendamento, e certificado vencido derruba o sistema);
  o Caddyfile é curto, o que reduz erro de configuração para quem opera sozinho;
  TLS moderno e redirecionamento para HTTPS já vêm ligados. Custo: menos material
  e menos gente que o conhece do que o Nginx, e menos desempenho bruto, o que não
  pesa neste volume.
- **Fastify em vez de Express:** validação por esquema e bom suporte a TypeScript,
  o que encaixa com "toda entrada validada, lista explícita de campos"; hooks por
  rota e serializadores de log próprios (usados no "negado por padrão" e no log
  sem dado pessoal); manutenção ativa e mais rápido. Custo: menos tutoriais que o
  Express. Qualquer um dos dois serviria; trocar agora custaria reescrever rotas e
  testes sem ganho claro.

Não usar Kubernetes, Keycloak, MinIO nem Redis: cada um é mais um serviço para
manter e o porte não pede.

Mesma origem para front e API (`/api`) dispensa CORS e permite cookie
`httpOnly`.

## 3. Banco de dados

**Instância:** PostgreSQL 19, nunca exposto à internet. Acesso administrativo
só por túnel SSH (porta presa em `127.0.0.1`).

**Ajustes iniciais (VPS de 8 GB compartilhado):**

| Parâmetro | Valor |
|---|---|
| `shared_buffers` | 1GB |
| `effective_cache_size` | 3GB |
| `work_mem` | 16MB |
| `maintenance_work_mem` | 256MB |
| `max_connections` | 50 (pool da API: 10) |
| `password_encryption` | scram-sha-256 |
| `log_min_duration_statement` | 500ms |

Regras que dependem de data (ex.: expiração do link) usam `America/Sao_Paulo`.

**Usuários do banco:**

| Usuário | Permissão |
|---|---|
| `netuno_migrador` | Dono do schema; só o passo de migração usa |
| `netuno_app` | Leitura e escrita, sem DDL; em `auditoria`, só `INSERT` e `SELECT` |
| `netuno_portal_leitura` | Somente leitura nas views do schema `portal` (role e senha criadas pelo script de preparação; os grants, pela migração) |

As roles e os bancos são criados fora das migrações (`scripts/preparar-banco.ps1` no
desenvolvimento; no servidor, o equivalente em `deploy/`). `netuno_migrador` é dono
dos bancos e do schema `public`; `netuno_app` e `netuno_portal_leitura` não têm DDL.

**Número do PI em produção (valor inicial).** O número vem da sequence `pi_numero_seq`
(saltos após falhas são aceitos; nunca repete). Ela nasce em 1; para **continuar uma numeração
existente**, depois de migrar e antes do primeiro PI real, rode no servidor, uma vez:

```
npm run pi:definir-proximo -- 1050     # o PRÓXIMO PI será PI-1050
```

O script usa o `.env` e o usuário `netuno_app`, grava `pi.numeracao_definida` na auditoria e recusa
valor menor ou igual ao maior PI já gravado. Também dá para fazer na tela de preferências
(`PATCH /api/interno/preferencias` com `proximoNumeroPi`). Sem Node no servidor, o equivalente em SQL,
como `netuno_app` (a função confere e trava; `setval` direto é negado):

```sql
select definir_proximo_numero_pi(1050);   -- devolve o próximo número de antes
```

Restaurar um backup não restaura a posição da sequence se ela for posterior ao dump; depois de
restaurar, confira o próximo número (`GET /interno/preferencias`) e, se preciso, redefina.

**Migrações:** SQL puro em `db/migrations/`, aplicado com **dbmate** antes de
subir a nova versão da API, sempre depois de um backup. Acesso a dados com
Kysely (SQL tipado e parametrizado).

**Mudanças no schema atual** (nunca foi aplicado num banco, então dá para
editar as migrações existentes):

- Acrescentar as tabelas de autenticação do Better Auth (usuário, sessão,
  conta, verificação, segundo fator), separadas para interno e portal.
- `usuarios.auth_id` e `portal_usuarios.auth_id` ligam à conta de
  autenticação; a senha da role do portal vem do `.env`.
- `anexos.storage_path` passa a ser caminho relativo no volume (feito na Etapa 4, com CHECK de formato).

## 4. Autenticação

Mantém os três mecanismos de acesso, agora na própria API:

- **Interno** (admin e desenvolvedor): e-mail e senha + **TOTP obrigatório**.
  Sem auto-cadastro; o primeiro admin é criado por script no servidor.
- **Portal:** convite, e-mail e senha + TOTP obrigatório.
- **Link por PI + OTP:** sem mudança no desenho ([06-seguranca.md](06-seguranca.md), seção 2.4).

Sessão em cookie `__Host-`, `httpOnly`, `Secure`, `SameSite`, revogável no
banco, com verificação de `Origin` nas escritas. O usuário não perde a sessão
no reload.

Convite e recuperação de senha passam a depender de e-mail **já na primeira
versão**.

### 4.1 E-mail (SMTP)

Implementado em `src/auth/email.ts` (nodemailer). Variáveis no `.env` do servidor
(`.env.example`): `SMTP_HOST` (`smtp.gmail.com`), `SMTP_PORT`, `SMTP_USUARIO`,
`SMTP_SENHA` (**senha de app** da conta criada para o software, com verificação
em duas etapas), `SMTP_REMETENTE_NOME`, `SMTP_REMETENTE_ENDERECO` e, só para
portas fora de 587/465, `SMTP_MODO_TLS` (`starttls` ou `implicito`).

- Em produção a API **não inicia** sem as seis variáveis (a mensagem cita só
  nomes). Em desenvolvimento, SMTP definido envia de verdade; vazio grava em
  `tmp/emails`.
- Porta 587: STARTTLS obrigatório (sem STARTTLS a conexão é recusada, nunca cai
  para texto puro); 465: TLS implícito. Certificado verificado, TLS 1.2+,
  timeouts de 10 s (conexão) e 20 s (socket).
- Destinatário validado (sem CR/LF, vírgula, aspas ou ângulos). Falha de envio
  vira só um código genérico no log (`CONEXAO`, `TLS`, `AUTENTICACAO`,
  `TEMPO_ESGOTADO`...), sem endereço, link ou token, e não altera a resposta HTTP.
- Teste no servidor, sem imprimir segredos: `npm run email:testar -- seu@email`.
- Gmail/Workspace limita o remetente à conta autenticada (ou alias cadastrado):
  `SMTP_REMETENTE_ENDERECO` deve ser a própria conta ou um alias dela.

## 5. Arquivos (anexos, logo, ícone)

- Raiz configurada por `ARMAZENAMENTO_DIR` (em produção, caminho **absoluto** obrigatório:
  `/srv/netuno/anexos`, o volume do compose); em desenvolvimento o padrão é `tmp/armazenamento`
  (ignorada pelo git). Nunca dentro de uma pasta servida pelo Caddy: os arquivos só saem pela API.
  Layout: `{processo_id}/{anexo_id}` (anexos), `empresa/{logo|icone}-{uuid}` (imagens) e `tmp/`
  (uploads em andamento, no mesmo volume para o `rename` ser atômico; sobras com mais de 1 hora
  são apagadas ao subir a API). Nome original só no banco, sanitizado. Permissões: pasta do volume
  pertencente ao usuário que roda a API (`0700`).
- Upload em um passo (`multipart`, em streaming) pela API: limite de 25 MB como teto (a administração
  pode baixá-lo; 2 MB nas imagens da empresa), tipos aceitos escolhidos pela administração dentro de um
  catálogo fechado e sempre conferidos pelo **conteúdo** (docs/07, seções 2.8 e 2.9). Download pela API,
  depois de checar o acesso ao PI e, no portal, `visivelNoPortal`. Nada de `location` do Caddy
  apontando para o volume.
- Arquivo órfão (sem linha no banco) só nasce se o processo cair entre o `rename` e o commit;
  o contrário (linha sem arquivo) a API evita. Uma rotina de conferência periódica fica para a etapa de
  backup.
- Cópias: o original no VPS, a criptografada na Magalu e a imagem do servidor
  no backup da Hostinger.
- Espaço: estimativa de ~70 GB livres para anexos nos 100 GB. Se faltar, subir
  de plano ou mover para armazenamento de objetos.
- Antivírus (ClamAV) fica fora no início: consome bastante RAM. Reavaliar
  quando o portal aceitar upload (hoje é somente leitura).

## 6. Segurança do servidor

**Decidido em 2026-12-29:** sem restrição de acesso por IP ou VPN por ora; a
defesa é senha + TOTP, limite de tentativas, `fail2ban` e firewall. Passos em
`deploy/rede/LEIA-ME.md`; Caddyfile em `deploy/borda/`.

- Conta Hostinger com **2FA** (ela controla servidor e DNS).
- SSH só por chave, sem login de root, usuário próprio de deploy.
- Firewall do painel da Hostinger **e** `ufw`: só 22, 80 e 443. O Docker
  contorna o `ufw` nas portas publicadas: **só o Caddy publica portas**.
- `fail2ban` e atualizações automáticas de segurança (janela de reboot
  noturna).
- Segredos em `/srv/netuno/.env` (`chmod 600`), fora do git e com cópia num
  gerenciador de senhas.
- Limite de requisições na API (`@fastify/rate-limit`), mais rígido em login,
  OTP e link.
- Headers de segurança (CSP, HSTS etc.) no Caddy. A API não envia HSTS.
- Limite de requisições no Caddy também em `/api/publico/identidade/*` (sem sessão, consulta o banco a cada pedido) e nas rotas `/api/interno`.
- O link de redefinir senha e de convite leva o token na URL: o log de acesso
  do Caddy e da API **não pode gravá-lo** (ver
  [07-contrato-api.md](07-contrato-api.md)).
- **Nunca expor o front com o login mock:** ele aceita qualquer senha. Antes
  da autenticação real, só com `basic_auth` do Caddy na frente.

## 7. Backup e recuperação

**Decidido em 2026-12-21: por enquanto, só o backup padrão da Hostinger.**

- Semanal e incluso no plano. Pela central de ajuda em 2026-12-21: até 4
  cópias; snapshot manual, um só, que expira em 1 dia; restaurar
  **sobrescreve o VPS todo**, sem recuperação por arquivo.
- Complemento sem custo: `pg_dump` a cada 6 h no próprio disco (7 dias). Dá
  cópia consistente do banco dentro da imagem semanal e permite desfazer um
  erro sem restaurar o servidor.
- Snapshot manual antes de atualizações arriscadas.

**Riscos aceitos:**

- Perda do servidor pode custar **até uma semana** de dados.
- Não há cópia fora da Hostinger: problema na conta leva servidor e backups.
- Os backups não são criptografados em repouso e a Hostinger não informa o
  país onde ficam.

**Rever antes de usar com dados reais.** Próximo passo recomendado: cópia
criptografada (restic) na Magalu Cloud, no Brasil (cerca de R$ 2 a 10/mês).

## 8. Monitoramento e logs

- Disponibilidade: verificador externo em `/api/saude` (conferir se o plano
  gratuito permite uso comercial).
- Alerta se o `pg_dump` não rodar (ex.: Healthchecks.io).
- Alerta de disco acima de 80%.
- Logs do Docker **com rotação** (`max-size`), sem token nem dado pessoal.
- Auditoria da aplicação na tabela `auditoria`.

## 9. Deploy

**Publicação por branch** (decidido em 2026-12-29): push na `develop` → ambiente de
desenvolvimento; push na `main` (merge da `develop`) → produção. GitHub Actions
(`.github/workflows/deploy.yml`): `typecheck`, `npm audit` e `npm test` (com um Postgres 19
descartável no próprio job) → imagens no GHCR com tag = SHA do commit → por SSH no VPS, com
GitHub Environments (`development`, `production`) e segredos separados; produção pode exigir
aprovação manual. No servidor, `deploy.sh` de cada ambiente faz: backup (produção), migração,
`docker compose up`, teste de saúde, e volta sozinho à tag anterior se falhar; `deploy.sh --voltar`
volta à mão (as migrações precisam ser compatíveis com a versão anterior).

O disparo automático fica **desligado** até o primeiro deploy manual dar certo: liga-se criando a
variável de repositório `DEPLOY_AUTOMATICO=true`. Passo a passo em `deploy/app/LEIA-ME.md`.
Falta o `lint` do back-end (não existe script).

Desenvolvimento local: PostgreSQL 19 instalado no Windows, sem Docker. Este repositório é o do
back-end; compose, Caddyfile e scripts ficam em `deploy/` (`app/` por ambiente, `borda/` o Caddy,
`linux/`, `docker/`, `rede/`).

## 10. DNS (Hostinger)

- Registros **A** (e AAAA, se usar IPv6) de `netuno`, `dev.netuno` e `portal` para o IP do
  VPS (o `dev.netuno` é criado por você no painel; o certificado sai pelo mesmo Caddy).
  O dev responde atrás de usuário e senha e com `noindex`.
- E-mail: conferir SPF, DKIM e DMARC do Google Workspace. Não mexer nos MX.
- Conferir no primeiro dia se o VPS consegue sair pela porta 587.
  O teste é `npm run email:testar -- endereco@exemplo.com.br` (ver seção 4.1).

## 11. Ordem de execução

1. Revisar este plano e contratar o VPS.
2. Provisionar e endurecer o servidor, DNS (`netuno` e `dev.netuno`), borda, os dois ambientes
   (primeiro o dev; produção só depois de o dev rodar bem), `pg_dump` local.
3. Banco: ajustar e aplicar as migrações.
4. API com autenticação real; trocar o provedor mock no front.
5. CRUD na API e migração dos Contexts.
6. Anexos, numerário em PDF, e-mail.
7. Portal do cliente e link com OTP.

## 12. Custos e LGPD

### Custos

| Item | Custo |
|---|---|
| VPS KVM 2 | R$ 1.055,76 adiantados por 24 meses (R$ 43,99/mês); renovação R$ 77,99/mês |
| Backup semanal da Hostinger | incluso; o diário é pago (preço no painel) |
| E-mail (Google Workspace) e domínio | já contratados |
| Software, certificados, GitHub Actions | sem custo no volume esperado |

Total aproximado: **R$ 43,99/mês** nos primeiros 24 meses e **R$ 77,99/mês**
na renovação.

### LGPD: onde os dados ficam

Guardar cópia fora do Brasil é **transferência internacional** (Lei 13.709,
art. 33), que exige uma base: país com nível adequado reconhecido pela ANPD,
cláusulas-padrão contratuais ou outra hipótese do artigo. Criptografar antes
de enviar reduz o risco, mas não tratar como dispensa. O país do backup da
Hostinger não é informado, então ele pode configurar transferência. Registrar
no aviso de privacidade a Hostinger (empresa estrangeira; o contrato admite
tratamento fora do país de origem) e o e-mail (Google).

A confirmar com quem cuida do jurídico: regulamento de transferência
(Resolução CD/ANPD nº 19/2024) e o reconhecimento da União Europeia como
adequada (2026) não foram verificados na fonte oficial.

## 13. Em aberto

1. E-mail pelo Google Workspace (confirmar que o plano continua ativo).
2. Perguntar à Hostinger em que país ficam os backups do VPS.
