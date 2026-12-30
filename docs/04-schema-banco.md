# Schema do banco de dados

Proposta de schema relacional (**PostgreSQL 17** num VPS, ver
[08-implantacao-vps.md](08-implantacao-vps.md)),
derivada do modelo de domínio em [03-modelo-dominio.md](03-modelo-dominio.md).
Convenção: tabelas e colunas em `snake_case`, em português, espelhando os
nomes já usados no front-end (só troca de `camelCase` para `snake_case`).

O SQL executável correspondente está em
[`db/migrations/20260808000000_initial_schema.sql`](../db/migrations/20260808000000_initial_schema.sql).
Mudanças de segurança (2026-12-19) estão numa migração incremental própria,
`20261219000000_seguranca_auth_auditoria.sql`. Os arquivos seguem o formato
do **dbmate** (`-- migrate:up` / `-- migrate:down`) e rodam como
`netuno_migrador`. Roles e bancos **não** são criados nas migrações: vêm do
script de preparação (`scripts/preparar-banco.ps1`, que o usuário executa).
Enquanto nenhum banco real existir, as migrações podem ser editadas; depois
de aplicadas num banco com dados, mudanças viram migrações novas.

**Permissões (Etapa 1, 2026-12-22):** a migração inicial dá a `netuno_app`
`USAGE` no schema `public` e, por `ALTER DEFAULT PRIVILEGES` do migrador,
`SELECT/INSERT/UPDATE/DELETE` em toda tabela futura e `USAGE/SELECT` em
sequences (sem `TRUNCATE`, sem DDL). Em `auditoria`, a segunda migração
revoga `UPDATE` e `DELETE`. `netuno_portal_leitura` só tem `USAGE` no
schema `portal` e `SELECT` nas views. `pgcrypto` saiu (`gen_random_uuid()` é
nativa). `public` não tem mais acesso ao schema `public`.

## Decisões de modelagem

- **`empresas` unificada**: clientes, exportadores, fornecedores de frete,
  agentes de carga, transportadores e recintos são todos a mesma tabela,
  diferenciados por uma tabela associativa `empresa_relacionamentos`
  (N:N com um enum de papel) — porque uma empresa pode acumular papéis
  (ex.: cliente e exportador ao mesmo tempo).
- **`numerarios` como tabela própria, 1:1 opcional com `processos`**: nem
  todo PI tem numerário, e quando tem, é só um.
- **`numerario_tributos` guarda um snapshot de texto (`descricao`)**, não só
  uma FK para o catálogo — porque o catálogo pode ter itens renomeados ou
  inativados depois, e isso não deve alterar retroativamente um numerário já
  enviado ao cliente. Ainda assim, guarda uma FK opcional
  `tributo_catalogo_id` para permitir relatórios agregados por tipo de
  tributo sem depender de match textual.
- **`tributos_catalogo` é soft-delete via `ativo`**, nunca `DELETE` — mesmo
  padrão do front-end, para não quebrar a FK opcional citada acima.
- **`empresas`, `contatos_empresa` e `comentarios` também são soft-delete via
  `ativo`** (resolvido 2026-08-15) — "inativar" um registro some das
  sugestões/listagens padrão mas preserva o histórico e não quebra FKs
  (ex.: um PI antigo continua apontando para uma empresa inativada).
  **`processo_produtos` e `anexos` são a exceção**: são `DELETE` de verdade,
  porque não são referenciados por nenhuma outra tabela. No caso de `anexos`,
  o `DELETE` precisa ser acompanhado da remoção do objeto no Storage.
- **`processo_produtos` tem `nome` + `quantidade`** (antes era só uma coluna
  `produto` de texto) — acompanhando a mudança do front-end de
  `produtos: string[]` para `Produto[]` em 2026-09-18.
- **`usuarios` também é soft-delete via `ativo`** (2026-09-24) — "inativar"
  revoga o acesso sem apagar o registro. Tinha ficado de fora da migração
  quando o campo foi adicionado no front-end; corrigido junto com a tela de
  gestão de usuários.
- **`tributos_catalogo.padrao`** (2026-09-24) — quais itens entram
  automaticamente em todo numerário novo. Antes era uma lista hardcoded no
  front-end (`TRIBUTOS_CATALOGO_PADRAO`, os mesmos 6 itens do seed); agora é
  um campo editável por item (tela `/admin/tributos`), então a
  aplicação/API deve gerar `numerario_tributos` de um numerário novo
  consultando `tributos_catalogo where padrao and ativo`, não uma lista
  fixa no código.
- **`preferencias_sistema` é singleton, separada de `empresa_config`**
  (2026-09-24) — mesmo padrão de linha única (índice único parcial), mas
  conceitualmente distinta: não é dado institucional da empresa, é
  comportamento do front-end (hoje só o separador de exibição do número do
  PI). `processos.numero` continua sempre `PI-{sequência}` no banco; o
  separador é só uma transformação de exibição, nunca deve ser aplicado ao
  dado armazenado nem à geração do próximo número.
- **`portal_usuarios` (nova, 2026-09-27)** — liga uma conta de autenticação do
  portal (`auth_id`) a uma `Empresa` (`empresa_id`), N:1 (uma empresa pode ter
  várias contas). Sem contrapartida em `domain.ts`: é infraestrutura de auth.
- **`processos.link_token_version` (nova, 2026-09-27)** — revogação do link de
  um PI ([06-seguranca.md](06-seguranca.md), 2.4): incrementar a coluna
  invalida todos os tokens já emitidos, sem blacklist. Também sem contrapartida em
  `domain.ts` pelo mesmo motivo do item acima.
- **Enums do Postgres** para todo conjunto fechado de valores (`pi_status`,
  `pi_modal`, `pi_tipo_carga`, `tipo_relacionamento_empresa`,
  `numerario_status`, `separador_numero_pi`) — mapeiam 1:1 para os
  `as const` arrays do TypeScript. `unidade_medida` e
  `canal_parametrizacao` (2026-09-27, ver abaixo) seguem o mesmo padrão,
  mas **ainda não têm** contrapartida em `domain.ts` — são campos novos que
  o front-end (Fase 1, mockado) ainda não modela.
- **`processo_produtos.unidade_medida` (2026-09-27)** — enum fixo (`kg`,
  `unidade`, `caixa`, `tonelada`, `litro`, `m3`) em vez de texto livre, pra
  não deixar "kg"/"Kg"/"quilos" coexistindo pro mesmo conceito. Lista pode
  crescer — é só adicionar valor ao enum.
- **`processos.canal_parametrizacao` (2026-09-27)** — nível de fiscalização
  da Receita Federal (`verde`/`amarelo`/`vermelho`), nullable: só é
  conhecido depois que a DI é registrada, por isso mora junto dos outros
  campos de Desembaraço (`numero_di`, `data_ci` etc.), não nas
  "Informações primárias".
- **Número do PI: sequence `pi_numero_seq` + trigger** (decisão final do usuário,
  2026-12-25, migração `20261225000000_numero_pi_sequence.sql`; substitui a tabela
  `pi_contador`, que existiu nas Etapas 1 a 4). O trigger `processos_atribui_numero`
  (BEFORE INSERT) grava `'PI-' || nextval('pi_numero_seq')` em `processos.numero`,
  sempre sobrescrevendo o que o cliente enviar. **Saltos são aceitos de propósito**:
  `nextval` não volta atrás, então um INSERT que falha ou uma transação desfeita
  deixa um buraco (PI-7, PI-9). Números nunca se repetem, e criações simultâneas não
  se serializam. A sequence nasce em 1 (`minvalue 1 maxvalue 999999999 no cycle`) e,
  num banco que já tinha PIs, continua acima do maior número e do contador antigo.
  **Valor inicial em produção:** definido pelo usuário com
  `npm run pi:definir-proximo -- <n>` (ou, na API, `PATCH /interno/preferencias`
  `{ proximoNumeroPi }`); ver docs/08, seção 3. Os dois chamam a função
  `definir_proximo_numero_pi(n)`: `SECURITY DEFINER`, dona = `netuno_migrador`, com
  `EXECUTE` só para `netuno_app`. Ela trava `processos` em `SHARE ROW EXCLUSIVE` (espera
  inserts em andamento e segura os novos), lê o maior `PI-n`, recusa `n` <= maior
  (`NP001`) ou fora de 1..999999999 (`NP002`) e faz o `setval(..., n, false)`. Menor
  privilégio: `netuno_app` tem USAGE e SELECT na sequence (default privileges; o trigger
  só precisa de `nextval`), **não** UPDATE; não consegue chamar `setval` direto.
  `setval` não é transacional (um rollback depois dele não o desfaz); a API o chama por
  último na transação. `proximoNumeroPi` (leitura) = `last_value + 1` se `is_called`,
  senão `last_value`. O `down` recria `pi_contador` com o maior entre o último número
  usado e o maior PI.
- **Índices de unicidade sem diferenciar maiúsculas:** `usuarios` por
  `lower(email)` e `tributos_catalogo` por `lower(nome)` (o `domain.ts` exige).
  **CNPJ é único pelo valor normalizado** (migração da Etapa 3, abaixo).
- `preferencias_sistema` nasce com a linha padrão (como `configuracao_seguranca`);
  `empresa_config` ganhou a linha na migração da Etapa 3.
- **`exportador_id` é FK opcional para `empresas`** (resolvido 2026-08-15) —
  ver a nota em [03-modelo-dominio.md](03-modelo-dominio.md) sobre como o
  front-end resolve isso sem exigir cadastro prévio (cria a empresa
  automaticamente quando o nome digitado não corresponde a nenhuma
  sugestão).
- **RLS (Row Level Security)** ainda não está no schema — a Fase 1 do
  front-end não tem autenticação, então não há ainda um "usuário logado"
  para uma policy referenciar. A filtragem de acesso é feita no código da API
  ([06-seguranca.md](06-seguranca.md), seção 3); RLS fica como possível camada
  extra.

## Diagrama ER

```mermaid
erDiagram
    EMPRESAS {
        uuid id PK
        text nome_fantasia
        text razao_social
        boolean estrangeira
        text cnpj
        text tax_id
        text pais
        text site
        text telefone
        text email
        boolean ativo
        timestamptz criado_em
        timestamptz atualizado_em
    }

    EMPRESA_RELACIONAMENTOS {
        uuid empresa_id PK_FK
        enum tipo PK
    }

    CONTATOS_EMPRESA {
        uuid id PK
        uuid empresa_id FK
        text nome
        text telefone
        text email
        boolean ativo
    }

    EMPRESA_CONFIG {
        uuid id PK
        text nome
        text razao_social
        text cnpj
        text responsavel
        text endereco
        text email
        text telefone
        text banco
        text agencia
        text conta
        text pix
        text logo_horizontal_caminho
        text logo_horizontal_tipo_mime
        text icone_caminho
        text icone_tipo_mime
        timestamptz atualizado_em
    }

    USUARIOS {
        uuid id PK
        text nome
        text email
        text cargo
        timestamptz criado_em
        boolean ativo
        text auth_id UK
        enum papel
    }

    CONFIGURACAO_SEGURANCA {
        uuid id PK
        integer otp_validade_min
        integer sessao_link_duracao_min
        integer otp_tentativas
        integer otp_intervalo_envio_seg
        integer otp_envios_por_hora
        integer link_validade_dias_pos_encerramento
        timestamptz atualizado_em
        uuid atualizado_por FK
    }

    LINK_OTP {
        uuid id PK
        uuid processo_id FK
        uuid contato_id FK
        text codigo_hash
        timestamptz expira_em
        integer tentativas
        timestamptz usado_em
        timestamptz criado_em
    }

    LINK_ACESSOS {
        uuid id PK
        uuid processo_id FK
        timestamptz criado_em
        text ip_truncado
    }

    AUDITORIA {
        uuid id PK
        timestamptz criado_em
        uuid usuario_id FK
        enum grupo
        text acao
        text entidade
        uuid entidade_id
        jsonb valor_anterior
        jsonb valor_novo
        text ip_truncado
    }

    PORTAL_USUARIOS {
        uuid id PK
        uuid empresa_id FK
        text auth_id UK
        text email
        boolean ativo
        timestamptz criado_em
    }

    PREFERENCIAS_SISTEMA {
        uuid id PK
        enum separador_numero_pi
    }

    PROCESSOS {
        uuid id PK
        text numero UK
        uuid cliente_id FK
        enum status
        enum modal
        uuid fornecedor_frete_id FK
        uuid exportador_id FK
        text referencia_cliente
        boolean licenca_importacao
        enum tipo_carga
        text navio
        text origem
        text destino
        date previsao_embarque
        date previsao_chegada
        text hbl_hawb
        text conhecimento_embarque
        date data_liberacao_mapa
        date data_chegada
        date data_presenca_carga
        date numerario_enviado_em
        date numerario_pago_em
        text numero_di
        date data_ci
        date data_siscargo
        date data_icms
        date data_encerramento
        enum canal_parametrizacao
        integer link_token_version
        timestamptz criado_em
        timestamptz atualizado_em
    }

    PROCESSO_FORNECEDORES_COTADOS {
        uuid processo_id PK_FK
        uuid empresa_id PK_FK
    }

    PROCESSO_PRODUTOS {
        uuid id PK
        uuid processo_id FK
        text nome
        numeric quantidade
        enum unidade_medida
    }

    NUMERARIOS {
        uuid id PK
        uuid processo_id FK_UK
        text invoice
        numeric cotacao_moeda
        enum status
    }

    TRIBUTOS_CATALOGO {
        uuid id PK
        text nome UK
        boolean ativo
        boolean padrao
    }

    NUMERARIO_TRIBUTOS {
        uuid id PK
        uuid numerario_id FK
        uuid tributo_catalogo_id FK
        text descricao
        numeric valor
    }

    COMENTARIOS {
        uuid id PK
        uuid processo_id FK
        text autor
        uuid usuario_id FK
        text texto
        timestamptz criado_em
        boolean visivel_no_portal
        enum estagio
        boolean ativo
    }

    ANEXOS {
        uuid id PK
        uuid processo_id FK
        text nome_arquivo
        text nome_original
        text tipo_mime
        bigint tamanho_bytes
        timestamptz enviado_em
        boolean visivel_no_portal
        text storage_path
    }

    EMPRESAS ||--o{ EMPRESA_RELACIONAMENTOS : "possui papel"
    EMPRESAS ||--o{ CONTATOS_EMPRESA : "possui"
    EMPRESAS ||--o{ PORTAL_USUARIOS : "tem contas de portal"
    EMPRESAS ||--o{ PROCESSOS : "e cliente em (cliente_id)"
    EMPRESAS ||--o{ PROCESSOS : "e fornecedor aceito em (fornecedor_frete_id)"
    EMPRESAS ||--o{ PROCESSOS : "e exportador em (exportador_id)"
    EMPRESAS ||--o{ PROCESSO_FORNECEDORES_COTADOS : "e cotado em"
    PROCESSOS ||--o{ PROCESSO_FORNECEDORES_COTADOS : "convida"
    PROCESSOS ||--o{ PROCESSO_PRODUTOS : "contem"
    PROCESSOS ||--o| NUMERARIOS : "possui"
    PROCESSOS ||--o{ COMENTARIOS : "possui"
    PROCESSOS ||--o{ ANEXOS : "possui"
    NUMERARIOS ||--o{ NUMERARIO_TRIBUTOS : "possui"
    TRIBUTOS_CATALOGO ||--o{ NUMERARIO_TRIBUTOS : "sugere descricao para"
    PROCESSOS ||--o{ LINK_OTP : "tem OTPs de link"
    CONTATOS_EMPRESA ||--o{ LINK_OTP : "recebe codigo"
    PROCESSOS ||--o{ LINK_ACESSOS : "registra acessos por link"
    USUARIOS ||--o{ COMENTARIOS : "e autor de (usuario_id)"
    USUARIOS ||--o{ AUDITORIA : "executa"
    USUARIOS ||--o| CONFIGURACAO_SEGURANCA : "alterou por ultimo"
```

> `USUARIOS.id` não é a chave da conta de autenticação: a ligação é por
> `auth_id` (único, nullable), tanto em `usuarios` quanto em
> `portal_usuarios`. `usuarios.papel` é `admin` (padrão) ou `desenvolvedor`.
> As tabelas do Better Auth (Etapa 2) estão em
> `db/migrations/20261222000000_better_auth.sql`: `auth_usuario`, `auth_sessao`,
> `auth_conta` (hash da senha), `auth_verificacao` e `auth_dois_fatores` (TOTP
> cifrado). `usuarios.auth_id` é FK para `auth_usuario(id)` (`on delete set null`).
> São infraestrutura: o front nunca as vê. O Kysely usa `CamelCasePlugin`.
> `EMPRESA_CONFIG`, `PREFERENCIAS_SISTEMA` e `CONFIGURACAO_SEGURANCA` são
> tabelas singleton (uma única linha, reforçada por índice único parcial) —
> só `CONFIGURACAO_SEGURANCA` se liga a outra tabela (`atualizado_por`).

## Segurança, auditoria e portal (migração 2026-12-19)

Migração incremental
[`db/migrations/20261219000000_seguranca_auth_auditoria.sql`](../db/migrations/20261219000000_seguranca_auth_auditoria.sql),
derivada de [06-seguranca.md](06-seguranca.md). A migração inicial **não** foi
editada.

- **`configuracao_seguranca`** (singleton, nasce com uma linha de padrões):
  `otp_validade_min` 5 (1-30), `sessao_link_duracao_min` 240 (15-720),
  `otp_tentativas` 5 (3-10), `otp_intervalo_envio_seg` 60 (30-600),
  `otp_envios_por_hora` 5 (1-20), `link_validade_dias_pos_encerramento` 30
  (1-365). Os limites são CHECKs e espelham
  `LIMITES_CONFIGURACAO_SEGURANCA` em `domain.ts`. `atualizado_por` guarda
  quem alterou; o histórico (anterior/novo) vai para `auditoria`.
- **`link_otp`**: só o HMAC do código (`codigo_hash`), `expira_em`,
  `tentativas`, `usado_em`. FKs com `on delete cascade` para `processos` e
  `contatos_empresa` (contatos são soft delete; o cascade só vale para
  remoção real do PI). Índices por `(processo_id, criado_em)` e
  `(contato_id, criado_em)` (limite de envios/hora e intervalo mínimo) e por
  `expira_em` (limpeza).
- **`link_acessos`**: PI, hora e IP **truncado pela aplicação**. Retenção de
  90 dias.
- **`limpar_link_efemeros()`**: apaga OTPs expirados há mais de 1 dia (a
  janela de 1 h do limite de envios precisa das linhas recentes) e acessos
  com mais de 90 dias. Deve ser chamada por job agendado.
- **`auditoria`** (append-only): `usuario_id` (nulo para ações do sistema),
  `grupo` no momento da ação, `acao`, `entidade`, `entidade_id`,
  `valor_anterior`/`valor_novo` (`jsonb`, sem segredos), `ip_truncado` e `processo_id` (PI do evento, sem FK;
  migração `20261229000000`, índice parcial por `(processo_id, criado_em desc, id desc)`).
  Trigger bloqueia `UPDATE`, `DELETE` e `TRUNCATE`, e há `REVOKE` para
  `public`. A FK para `usuarios` não tem `on delete` (usuário é soft delete).
  A expurgação por retenção de 5 anos exige rotina de manutenção que
  desliga o trigger.
- **`comentarios.usuario_id`** (FK nullable): `autor` texto continua
  obrigatório para legado e exibição.
- **`anexos`**: `nome_original` (como enviado; `nome_arquivo` é o nome de
  exibição sanitizado), `tipo_mime` e `check (tamanho_bytes >= 0)`.
- **Schema `portal` + role `netuno_portal_leitura`**: views
  `portal.processos`, `produtos`, `numerarios`, `numerario_tributos`,
  `comentarios` (só `ativo` e `visivel_no_portal`; sem `autor`/`usuario_id`),
  `anexos` (só `visivel_no_portal`; sem `nome_original`), `dados_pagamento`
  (de `empresa_config`, só dados bancários) e `contas` (auth_id ->
  empresa). Ficam de fora fornecedor de frete/cotações, `usuarios`,
  contatos e qualquer comentário/anexo privado. O numerário em digitação
  (`nao_liberado`) é filtrado na view. A role é somente leitura
  (`default_transaction_read_only`) e sem acesso às tabelas; **a senha é
  aplicada fora da migração, no provisionamento**. O filtro por empresa
  continua no código da API; as views só aplicam regras globais.

## Ajustes da Etapa 3 (migração 2026-12-23)

Migração `20261223000000_cadastros_etapa3.sql` (as anteriores não foram editadas):

- **`ordem`** em `contatos_empresa`, `processo_produtos`, `numerario_tributos` e
  `processo_fornecedores_cotados`: sem ela o Postgres devolve as linhas em
  ordem indefinida depois de um UPDATE, e o front mostra as listas na ordem em
  que foram montadas. `tributos_catalogo.ordem` é coluna de identidade (ordem
  de cadastro; os seis itens padrão ficam primeiro).
- **CNPJ único** (`empresas_cnpj_normalizado_unico_idx`): índice sobre o CNPJ sem
  pontuação e em maiúsculas (cobre o CNPJ alfanumérico de 2026), contando empresas
  inativas. A API confere antes (`409 cnpj_duplicado`); o índice cobre duas
  requisições simultâneas. Substitui a decisão anterior "CNPJ não é único no banco".
- **`empresas_identificacao_check` removido**: o contrato diz que CNPJ, `taxId` e
  país são opcionais mesmo conforme `estrangeira` (empresa em elaboração; troca de
  brasileira para estrangeira com o outro documento ainda preenchido). O formato
  do CNPJ é validado na API.
- **`empresa_config`** nasce com a linha única (`nome` e `razao_social` vazios): a API só faz UPDATE.
- **Número do PI**: era a tabela `pi_contador` com gatilho nesta etapa; trocada por
  sequence em 2026-12-25 (ver "Número do PI" no início, e a seção "Ajustes de 2026-12-25"
  abaixo). O número é sempre `PI-{n}`, sem zeros à esquerda (o mock do front tem
  `PI-0994`; no banco vira `PI-994`).
- Alterações em itens do PI (produtos, comentários, numerário, cotações) atualizam
  `processos.atualizado_em` explicitamente: o gatilho só dispara em UPDATE da
  própria linha.

## Ajustes da Etapa 4 (migração 2026-12-24)

Migração `20261224000000_anexos_identidade_etapa4.sql` (as anteriores não foram editadas;
nada novo a conceder: o `netuno_app` já tem SELECT/INSERT/UPDATE/DELETE por default privileges):

- **`empresa_config`**: `logo_horizontal_url` e `icone_url` viram `logo_horizontal_caminho` e
  `icone_caminho` (o banco guarda o caminho do arquivo, nunca uma URL; docs/03 já dizia isso),
  mais `logo_horizontal_tipo_mime` e `icone_tipo_mime`. CHECKs: caminho e tipo andam
  juntos (os dois nulos ou os dois preenchidos) e o caminho só pode ter o formato
  `empresa/{logo|icone}-{uuid}`. A URL que o front recebe (`/api/publico/identidade/{logo|icone}?v={uuid}`, rota pública desde 2026-12-25)
  é montada pela API.
- **`anexos.storage_path`**: CHECK `anexos_storage_path_check`: nulo (linha sem arquivo,
  legado do mock) ou `{processo_id}/{anexo_id}`, dois UUIDs minúsculos. Relativo à raiz do
  armazenamento (`ARMAZENAMENTO_DIR`). Barra `..`, caminho absoluto e nome do usuário no banco,
  mesmo que um bug futuro tente gravá-los.
- `anexos.id` é gerado pelo servidor antes do INSERT (o caminho em disco depende dele).
  `nome_original` guarda o nome enviado **sanitizado**; `nome_arquivo` é o nome de exibição
  (sanitizado, com a extensão coerente com o tipo detectado); `tipo_mime` sai do conteúdo.

## Ajustes de 2026-12-25 (migrações `20261225000000` e `20261225000100`)

- **Número do PI por sequence** (`20261225000000_numero_pi_sequence.sql`): descrito em
  "Número do PI". Remove `pi_contador`; cria `pi_numero_seq` e
  `definir_proximo_numero_pi(bigint)`; troca a função do trigger.
- **`configuracao_anexos`** (`20261225000100_configuracao_anexos.sql`): linha única com
  `tipos_permitidos text[]` e `tamanho_maximo_mb integer` (1 a 25, teto rígido), mais
  `atualizado_em` e `atualizado_por`. Padrão = todo o catálogo e 25 MB (a lista da Etapa 4).
  O CHECK `configuracao_anexos_tipos_check` exige de 1 a 9 chaves e só do catálogo
  fechado do código (`pdf, png, jpeg, webp, xlsx, docx, xls, csv, xml`): nem um bug da API
  grava um tipo de fora. Tipo novo no catálogo = código + migração que amplie o CHECK. A
  tabela guarda só quais tipos entram; **a detecção pelo conteúdo e o bloqueio de SVG, HTML,
  executável e macro vivem no código e não são configuráveis**. O download de anexo já
  existente não depende da configuração. Auditoria: `configuracao_anexos.atualizada`.

## Mapeamento tipo TypeScript → tabela

| Tipo em `domain.ts` | Tabela(s) |
|---|---|
| `Empresa` | `empresas` + `empresa_relacionamentos` + `contatos_empresa` |
| `EmpresaConfig` | `empresa_config` (singleton) |
| `PreferenciasSistema` | `preferencias_sistema` (singleton) |
| `Usuario` | `usuarios` (+ `papel`, `auth_id`) |
| `ConfiguracaoSeguranca` | `configuracao_seguranca` (singleton) |
| `ConfiguracaoAnexos` (só API) | `configuracao_anexos` (singleton) |
| `ProcessoImportacao` | `processos` + `processo_fornecedores_cotados` |
| `Produto` | `processo_produtos` |
| `Numerario` | `numerarios` |
| `ItemTributo` | `numerario_tributos` |
| `TributoCatalogo` | `tributos_catalogo` |
| `Comentario` | `comentarios` |
| `Anexo` | `anexos` |

`portal_usuarios`, `link_otp`, `link_acessos` e `auditoria` não têm uma
linha aqui porque não são tipos de domínio de negócio — são tabelas de
infraestrutura de auth/segurança, sem contrapartida em `domain.ts`.

## O que ainda falta decidir antes de provisionar

0. ~~Camada de API e hospedagem~~ → **[DECIDIDO 2026-12-21]** API Node e
   PostgreSQL num VPS. Ver [08-implantacao-vps.md](08-implantacao-vps.md).
1. ~~RLS e modelo de auth~~ → **[DECIDIDO]** contas internas e contas do
   portal separadas, mais link assinado por PI. Enforcement no código da API,
   não RLS. Ver [06-seguranca.md](06-seguranca.md).
2. ~~Unidade de medida de `processo_produtos.quantidade`~~ → **[DECIDIDO
   2026-09-27]** enum fixo `unidade_medida` (`kg`, `unidade`, `caixa`,
   `tonelada`, `litro`, `m3`), coluna nova em `processo_produtos`, default
   `'unidade'`. Lista pode crescer depois — é só adicionar valor ao enum.
3. ~~Onde entra `canal de parametrização`~~ → **[DECIDIDO 2026-09-27]** aba
   Desembaraço, junto de `numero_di`/`data_ci`/etc. — só é conhecido depois
   que a DI é registrada. Enum `canal_parametrizacao` (`verde`, `amarelo`,
   `vermelho`), coluna nullable em `processos`.
4. ~~Confirmar semântica de `data_ci` e `data_siscargo`~~ → **[CONFIRMADO
   2026-09-27]** a semântica documentada em
   [01-dominio-negocio.md](01-dominio-negocio.md) está correta, nomes
   definitivos.
5. ~~Onde ficam os arquivos~~ → **[DECIDIDO 2026-12-21]** no disco do
   servidor: `anexos/{processo_id}/{anexo_id}`, com o nome original só no
   banco (implementado na Etapa 4). Ver [08-implantacao-vps.md](08-implantacao-vps.md), seção 5.
6. ~~Geração do número do PI~~ → **[DECIDIDO 2026-12-25]** sequence `pi_numero_seq`, com
   saltos aceitos após falhas. Ver "Número do PI" no início deste documento.
