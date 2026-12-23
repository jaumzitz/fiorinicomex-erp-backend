# O que o front espera da API

## Qual contrato vale

| Assunto | Vale |
|---|---|
| Autenticação, papéis, segurança, portal, link | `07-contrato-api.md` |
| Rotas de cadastro e processo em `/interno` | `07-contrato-api.md`, seção 2.7 (consolidado na Etapa 3) |

A ligação das telas foi feita contra `referencia/contrato-implementado.md` (a API
local que já existiu; está no `git stash` do repositório do front). A Etapa 3
implementou esse comportamento com login e papéis, e as diferenças em relação à
proposta original de `07` estão na seção 2.7 de `07`. O arquivo de referência é
só histórico.

## Regras de que o front depende

- Base `/api`, **mesma origem**, sessão em cookie. Sem CORS. Em
  desenvolvimento o Vite (porta 5173) faz proxy para a API (porta 3000), então
  `http://localhost:5173` precisa ser origem aceita.
- Erro: `{ codigo, mensagem?, campos?: [{ campo, motivo }] }`. Sem o valor
  enviado. As rotas do Better Auth usam `{ code, message }`.
- Em `PATCH`, **`null` limpa o campo e ausente não mexe**. Nas respostas,
  opcional vazio vem ausente.
- Toda mutação devolve a **entidade completa** atualizada; criação responde
  `201`. Exceção: anexos (`POST` 201 e `PATCH` 200 devolvem só o `Anexo`; `DELETE` 204 sem corpo).
- `GET /interno/processos` devolve os PIs **completos**: o front mantém tudo
  em memória.
- `GET /interno/eu` devolve `Usuario`; `papel` ausente significa `admin`.
- `401` em rota autenticada faz o front encerrar a sessão.
- Campo desconhecido no corpo: `422`.
- Numerário: o front monta os tributos padrão e envia o corpo inteiro.
- Tributos do catálogo são identificados por `id`.
- `PATCH /interno/preferencias` (também `PUT`) aceita `proximoNumeroPi`; abaixo
  do maior PI + 1, `422`. O número vem de uma sequence: pode haver saltos
  (PI-7, PI-9) depois de uma falha; nunca repete.
- Logo e ícone: `EmpresaConfig.logoHorizontalUrl`/`iconeUrl` apontam para
  `/api/publico/identidade/{logo|icone}`, pública (sem sessão): a tela de login pode
  usar `<img src="/api/publico/identidade/logo">` e cair no fallback no `404`.
- Tipos de anexo aceitos: `GET /interno/anexos/tipos-aceitos` (qualquer usuário);
  configuração só para admin em `/interno/configuracao-anexos` (docs/07, 2.9).

## Pendências do lado do front

Proxy do Vite, trocar o provedor de autenticação para `api`, ligar os
Contexts e o upload de anexos. Anotar novas em `pendencias-front.md`.
