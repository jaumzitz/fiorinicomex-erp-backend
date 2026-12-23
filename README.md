# Netuno ERP: back-end

API e banco do ERP de importação da Fiorini Comex. O front-end fica em outro
repositório.

Comece por [CLAUDE.md](CLAUDE.md) e pelo
[plano de trabalho](docs/00-plano-de-trabalho.md).

## Desenvolvimento local

Requer Node 22+ e PostgreSQL instalado (sem Docker).

```
npm install
copy .env.example .env      # preencha as três senhas (NETUNO_*_SENHA)
powershell -ExecutionPolicy Bypass -File scripts\preparar-banco.ps1   # você executa; pede a senha do superusuário
npm run db:migrate              # banco de desenvolvimento
npm run db:migrate -- teste     # banco de teste (opcional; os testes o recriam)
npm run dev                     # API em http://127.0.0.1:3000/api/saude
npm run typecheck && npm test && npm run build
```

O `.env` nunca vai para o git. `npm test` pula os testes de migração, com
aviso, enquanto as senhas não estiverem no `.env`. O teste de migração apaga e
recria o schema do banco `netuno_test` (nunca o de desenvolvimento).
`npm run db:rollback` desfaz a última migração; `npm run db:nova -- nome` cria
uma migração.
