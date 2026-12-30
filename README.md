# Netuno ERP: back-end

API e banco do ERP de importação da Fiorini Comex. O front-end fica em outro
repositório.

Comece por [CLAUDE.md](CLAUDE.md) e pelo
[plano de trabalho](docs/00-plano-de-trabalho.md).

## Glossário

Peças da stack e onde cada uma roda. O código é o mesmo no seu computador e no
VPS; o que muda é o que fica em volta dele.

| Termo | O que é | Onde roda |
|---|---|---|
| **PI** | Processo de Importação, a entidade central do sistema | — |
| **API** | O programa que recebe os pedidos do front e responde | Local e VPS |
| **Fastify** | Framework da API: recebe as requisições, valida e responde | Local e VPS |
| **Zod** | Biblioteca que confere se os dados recebidos têm o formato esperado | Local e VPS |
| **Kysely** | Biblioteca para montar consultas SQL com segurança (sempre parametrizadas) | Local e VPS |
| **PostgreSQL** | O banco de dados | Instalado no Windows; no VPS, em contêiner |
| **dbmate** | Aplica as migrações (os arquivos SQL de `db/migrations/`) no banco | Local e VPS |
| **Migração** | Arquivo SQL que muda a estrutura do banco, com `up` e `down` | Local e VPS |
| **Better Auth** | Biblioteca de login: e-mail, senha, sessão em cookie e recuperação de senha | Local e VPS |
| **TOTP** | Código de 6 dígitos do aplicativo autenticador (segundo fator, obrigatório) | Local e VPS |
| **Sessão** | O que mantém o usuário logado, guardado no banco e num cookie | Local e VPS |
| **Origin** | Cabeçalho que diz de que site vem o pedido; a API recusa escritas de origem desconhecida | Local e VPS |
| **Docker / Compose** | Empacota cada peça (API, banco, Caddy) em um contêiner e sobe todas juntas | Só VPS (Etapa 5) |
| **Caddy** | Servidor web na frente da API: HTTPS automático, cabeçalhos de segurança e limite de requisições | Só VPS (Etapa 5) |
| **Caddyfile** | Arquivo de configuração do Caddy; ainda não existe | Só VPS (Etapa 5) |
| **VPS** | O servidor alugado (Hostinger) onde o sistema roda em produção; ainda não contratado | — |
| **Sequence** | Contador do PostgreSQL que gera o número do PI (pode pular números) | Local e VPS |
| **Auditoria** | Tabela que registra quem fez o quê; só aceita inserção e leitura | Local e VPS |

## Desenvolvimento local

Requer Node 22+ e PostgreSQL instalado (sem Docker).

```
npm install
copy .env.example .env      # preencha as três senhas (NETUNO_*_SENHA) e BETTER_AUTH_SECRET
powershell -ExecutionPolicy Bypass -File scripts\preparar-banco.ps1   # você executa; pede a senha do superusuário
npm run db:migrate              # banco de desenvolvimento
npm run db:migrate -- teste     # banco de teste (opcional; os testes o recriam)
npm run admin:criar             # cria o primeiro administrador (senha oculta no terminal)
npm run seed:demo              # (opcional) dados de demonstração do mock do front, só em netuno_dev vazio
npm run dev                     # API em http://127.0.0.1:3000/api/saude
npm run typecheck && npm test && npm run build
```

`npm run pi:definir-proximo -- 1050` define o número do próximo PI (continuar uma numeração existente;
recusa valor menor ou igual ao maior PI; ver `docs/08`, seção 3).

`npm run admin:resgate -- --totp --senha` devolve o acesso de uma conta que
perdeu o TOTP ou a senha (só no servidor; ver `docs/06`, seção 2.7).

Os e-mails de recuperação e de convite, em desenvolvimento sem `SMTP_*` no `.env`, são gravados em `tmp/emails/`
(ignorada pelo git); abra o arquivo para pegar o link. Com `SMTP_*` definido, o envio é real; `npm run email:testar -- seu@email` confere a configuração. Anexos, logo e ícone ficam em
`ARMAZENAMENTO_DIR` (padrão `tmp/armazenamento/`, também ignorada); em produção use um caminho
absoluto fora do repositório. Os testes usam uma pasta temporária do sistema. Os testes rodam em série
(`--test-concurrency=1`) porque compartilham o banco `netuno_test`.

O `.env` nunca vai para o git. `npm test` pula os testes de migração, com
aviso, enquanto as senhas não estiverem no `.env`. O teste de migração apaga e
recria o schema do banco `netuno_test` (nunca o de desenvolvimento).
`npm run db:rollback` desfaz a última migração; `npm run db:nova -- nome` cria
uma migração.
