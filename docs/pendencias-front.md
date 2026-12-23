# Pendências para o front

Registro de mudanças que o back-end precisa que o front faça (o front não é
editado a partir deste repositório).

## Etapa 1 (2026-12-22)

- Nenhuma mudança exigida ainda. `GET /api/saude` responde
  `{ "status": "ok", "banco": "ok" }` (200) ou
  `{ "status": "erro", "banco": "indisponivel" }` (503).
- Para as próximas etapas, o Vite precisará de proxy de `/api` para
  `http://127.0.0.1:3000` (mesma origem, cookie `httpOnly`).
- **Número do PI** (depende da escolha do usuário entre contador e sequence):
  não muda o contrato; `proximoNumeroPi` segue em `PUT/PATCH
  /interno/preferencias`.
- Inconsistência de verbo no contrato: `docs/07` diz `PUT /interno/preferencias`
  e `docs/09` diz `PATCH`. Definir na Etapa 3.
