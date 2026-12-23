# Netuno ERP: back-end

API e banco do ERP de importação da Fiorini Comex. O front-end fica em outro
repositório.

Comece por [CLAUDE.md](CLAUDE.md) e pelo
[plano de trabalho](docs/00-plano-de-trabalho.md).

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

Os e-mails de recuperação e de convite, em desenvolvimento, são gravados em `tmp/emails/`
(ignorada pelo git); abra o arquivo para pegar o link. Anexos, logo e ícone ficam em
`ARMAZENAMENTO_DIR` (padrão `tmp/armazenamento/`, também ignorada); em produção use um caminho
absoluto fora do repositório. Os testes usam uma pasta temporária do sistema. Os testes rodam em série
(`--test-concurrency=1`) porque compartilham o banco `netuno_test`.

O `.env` nunca vai para o git. `npm test` pula os testes de migração, com
aviso, enquanto as senhas não estiverem no `.env`. O teste de migração apaga e
recria o schema do banco `netuno_test` (nunca o de desenvolvimento).
`npm run db:rollback` desfaz a última migração; `npm run db:nova -- nome` cria
uma migração.
