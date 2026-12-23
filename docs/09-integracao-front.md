# O que o front espera da API

## Qual contrato vale

| Assunto | Vale |
|---|---|
| Autenticação, papéis, segurança, portal, link | `07-contrato-api.md` |
| Rotas de cadastro e processo em `/interno` | `referencia/contrato-implementado.md` |

O segundo descreve a API local que já existiu, e a ligação das telas foi feita
contra ele (está no `git stash` do repositório do front, para reaproveitar).
Ignore nele o que é do modo local (sem login, ator fixo). Ao implementar,
consolide tudo em `07` e apague esta distinção.

## Regras de que o front depende

- Base `/api`, **mesma origem**, sessão em cookie. Sem CORS. Em
  desenvolvimento o Vite (porta 5173) faz proxy para a API (porta 3000), então
  `http://localhost:5173` precisa ser origem aceita.
- Erro: `{ codigo, mensagem?, campos?: [{ campo, motivo }] }`. Sem o valor
  enviado. As rotas do Better Auth usam `{ code, message }`.
- Em `PATCH`, **`null` limpa o campo e ausente não mexe**. Nas respostas,
  opcional vazio vem ausente.
- Toda mutação devolve a **entidade completa** atualizada; criação responde
  `201`.
- `GET /interno/processos` devolve os PIs **completos**: o front mantém tudo
  em memória.
- `GET /interno/eu` devolve `Usuario`; `papel` ausente significa `admin`.
- `401` em rota autenticada faz o front encerrar a sessão.
- Campo desconhecido no corpo: `422`.
- Numerário: o front monta os tributos padrão e envia o corpo inteiro.
- Tributos do catálogo são identificados por `id`.
- `PATCH /interno/preferencias` aceita `proximoNumeroPi`; abaixo do maior PI
  + 1, `422`.

## Pendências do lado do front

Proxy do Vite, trocar o provedor de autenticação para `api`, ligar os
Contexts e o upload de anexos. Anotar novas em `pendencias-front.md`.
