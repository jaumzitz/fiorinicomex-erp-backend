// Processos (PI), produtos e comentários. Toda mutação devolve o
// `ProcessoImportacao` completo (referencia/contrato-implementado.md, seção 1).
import type { FastifyInstance } from 'fastify'
import { sql, type Kysely, type Selectable } from 'kysely'
import { z } from 'zod'
import type { Banco } from '../banco/conexao.js'
import {
  CANAIS_PARAMETRIZACAO,
  MODAIS,
  PI_STATUSES,
  TIPOS_CARGA,
  UNIDADES_MEDIDA,
  type ProcessoImportacao,
  type TipoRelacionamentoEmpresa,
} from '../dominio.js'
import { atorDe, auditar, diferencas, type Ator } from './auditoria.js'
import { invalido, naoEncontrado } from './erros.js'
import {
  dataOpcional,
  decimal,
  id,
  parametroId,
  quantidade,
  semCorpo,
  textoLivre,
  textoObrigatorio,
  textoOpcional,
  validar,
} from './validacao.js'

type Leitor = Kysely<Banco>

function agrupar<T, R>(linhas: T[], chave: (linha: T) => string, mapear: (linha: T) => R) {
  const grupos = new Map<string, R[]>()
  for (const linha of linhas) {
    const grupo = grupos.get(chave(linha))
    if (grupo) grupo.push(mapear(linha))
    else grupos.set(chave(linha), [mapear(linha)])
  }
  return grupos
}

/**
 * Todos os PIs, ou só um. Chamar dentro de uma transação para a leitura ser
 * consistente. "Opcional vazio" sai ausente (`undefined` não vai no JSON).
 */
export async function carregarProcessos(db: Leitor, processoId?: string): Promise<ProcessoImportacao[]> {
  const um = processoId !== undefined
  const processos = await db
    .selectFrom('processos')
    .selectAll()
    .$if(um, (q) => q.where('id', '=', processoId!))
    .orderBy('criadoEm', 'desc')
    // O número é sempre "PI-{n}": ordena pelo n.
    .orderBy(sql`substr(numero, 4)::bigint`, 'desc')
    .execute()
  const cotados = await db
    .selectFrom('processoFornecedoresCotados')
    .selectAll()
    .$if(um, (q) => q.where('processoId', '=', processoId!))
    .orderBy('ordem')
    .execute()
  const produtos = await db
    .selectFrom('processoProdutos')
    .selectAll()
    .$if(um, (q) => q.where('processoId', '=', processoId!))
    .orderBy('ordem')
    .orderBy('id')
    .execute()
  const numerarios = await db
    .selectFrom('numerarios')
    .selectAll()
    .$if(um, (q) => q.where('processoId', '=', processoId!))
    .execute()
  const tributos = await db
    .selectFrom('numerarioTributos as t')
    .innerJoin('numerarios as n', 'n.id', 't.numerarioId')
    .select(['t.numerarioId', 't.descricao', 't.valor'])
    .$if(um, (q) => q.where('n.processoId', '=', processoId!))
    .orderBy('t.ordem')
    .orderBy('t.id')
    .execute()
  const comentarios = await db
    .selectFrom('comentarios')
    .selectAll()
    .$if(um, (q) => q.where('processoId', '=', processoId!))
    .orderBy('criadoEm')
    .orderBy('id')
    .execute()
  const anexos = await db
    .selectFrom('anexos')
    .selectAll()
    .$if(um, (q) => q.where('processoId', '=', processoId!))
    .orderBy('enviadoEm')
    .orderBy('id')
    .execute()

  const cotadosPor = agrupar(cotados, (c) => c.processoId, (c) => c.empresaId)
  const produtosPor = agrupar(produtos, (p) => p.processoId, (p) => ({
    id: p.id,
    nome: p.nome,
    quantidade: Number(p.quantidade),
    unidadeMedida: p.unidadeMedida,
  }))
  const tributosPor = agrupar(tributos, (t) => t.numerarioId, (t) => ({
    descricao: t.descricao,
    valor: Number(t.valor),
  }))
  const numerarioPor = new Map(
    numerarios.map((n) => [
      n.processoId,
      {
        invoice: n.invoice,
        cotacaoMoeda: Number(n.cotacaoMoeda),
        tributos: tributosPor.get(n.id) ?? [],
        status: n.status,
      },
    ]),
  )
  const comentariosPor = agrupar(comentarios, (c) => c.processoId, (c) => ({
    id: c.id,
    autor: c.autor,
    usuarioId: c.usuarioId ?? undefined,
    texto: c.texto,
    criadoEm: c.criadoEm.toISOString(),
    visivelNoPortal: c.visivelNoPortal,
    estagio: c.estagio ?? undefined,
    ativo: c.ativo,
  }))
  const anexosPor = agrupar(anexos, (a) => a.processoId, (a) => ({
    id: a.id,
    nomeArquivo: a.nomeArquivo,
    nomeOriginal: a.nomeOriginal ?? undefined,
    tipoMime: a.tipoMime ?? undefined,
    tamanhoBytes: Number(a.tamanhoBytes),
    enviadoEm: a.enviadoEm.toISOString(),
    visivelNoPortal: a.visivelNoPortal,
  }))

  return processos.map((p) => ({
    id: p.id,
    numero: p.numero,
    clienteId: p.clienteId,
    status: p.status,
    modal: p.modal,
    fornecedoresCotadosIds: cotadosPor.get(p.id),
    fornecedorFreteId: p.fornecedorFreteId ?? undefined,
    exportadorId: p.exportadorId ?? undefined,
    referenciaCliente: p.referenciaCliente ?? undefined,
    licencaImportacao: p.licencaImportacao ?? undefined,
    tipoCarga: p.tipoCarga ?? undefined,
    navio: p.navio ?? undefined,
    origem: p.origem ?? undefined,
    destino: p.destino ?? undefined,
    previsaoEmbarque: p.previsaoEmbarque ?? undefined,
    previsaoChegada: p.previsaoChegada ?? undefined,
    hblHawb: p.hblHawb ?? undefined,
    conhecimentoEmbarque: p.conhecimentoEmbarque ?? undefined,
    dataLiberacaoMapa: p.dataLiberacaoMapa ?? undefined,
    dataChegada: p.dataChegada ?? undefined,
    dataPresencaCarga: p.dataPresencaCarga ?? undefined,
    numerario: numerarioPor.get(p.id),
    numerarioEnviadoEm: p.numerarioEnviadoEm ?? undefined,
    numerarioPagoEm: p.numerarioPagoEm ?? undefined,
    numeroDi: p.numeroDi ?? undefined,
    dataCi: p.dataCi ?? undefined,
    dataSiscargo: p.dataSiscargo ?? undefined,
    dataIcms: p.dataIcms ?? undefined,
    canalParametrizacao: p.canalParametrizacao ?? undefined,
    dataEncerramento: p.dataEncerramento ?? undefined,
    produtos: produtosPor.get(p.id) ?? [],
    criadoEm: p.criadoEm.toISOString(),
    atualizadoEm: p.atualizadoEm.toISOString(),
    comentarios: comentariosPor.get(p.id) ?? [],
    anexos: anexosPor.get(p.id) ?? [],
  }))
}

export async function carregarProcesso(db: Leitor, processoId: string) {
  const [processo] = await carregarProcessos(db, processoId)
  if (!processo) throw naoEncontrado()
  return processo
}

/** Trava a linha do PI até o fim da transação: duas edições do mesmo PI não se misturam. */
export async function exigirProcesso(db: Leitor, processoId: string): Promise<Selectable<Banco['processos']>> {
  const linha = await db
    .selectFrom('processos')
    .selectAll()
    .where('id', '=', processoId)
    .forUpdate()
    .executeTakeFirst()
  if (!linha) throw naoEncontrado()
  return linha
}

/** Registra que algo do PI mudou fora da própria tabela (produtos, comentários, numerário). */
export async function tocarProcesso(db: Leitor, processoId: string) {
  // O gatilho `processos_set_atualizado_em` grava now().
  await db.updateTable('processos').set({ atualizadoEm: new Date() }).where('id', '=', processoId).execute()
}

/** A empresa escolhida precisa estar ativa e ter o papel certo. */
async function exigirEmpresa(db: Leitor, campo: string, empresaId: string, tipo: TipoRelacionamentoEmpresa) {
  const achada = await db
    .selectFrom('empresas as e')
    .innerJoin('empresaRelacionamentos as r', 'r.empresaId', 'e.id')
    .select('e.id')
    .where('e.id', '=', empresaId)
    .where('e.ativo', '=', true)
    .where('r.tipo', '=', tipo)
    .executeTakeFirst()
  if (!achada) throw invalido(campo, 'empresa_invalida')
}

const esquemaCriar = z.strictObject({ clienteId: id, modal: z.enum(MODAIS) })

const idOpcional = id.or(z.literal('')).nullable().transform((v) => v || null).optional()

const esquemaPatch = z.strictObject({
  exportadorId: idOpcional,
  fornecedorFreteId: idOpcional,
  /** Substitui o conjunto inteiro. */
  fornecedoresCotadosIds: z.array(id).max(200).nullable().optional(),
  referenciaCliente: textoOpcional(200),
  licencaImportacao: z.boolean().nullable().optional(),
  tipoCarga: z.enum(TIPOS_CARGA).nullable().optional(),
  modal: z.enum(MODAIS).optional(),
  navio: textoOpcional(200),
  origem: textoOpcional(200),
  destino: textoOpcional(200),
  previsaoEmbarque: dataOpcional,
  previsaoChegada: dataOpcional,
  hblHawb: textoOpcional(100),
  conhecimentoEmbarque: textoOpcional(100),
  dataLiberacaoMapa: dataOpcional,
  dataChegada: dataOpcional,
  dataPresencaCarga: dataOpcional,
  numerarioEnviadoEm: dataOpcional,
  numerarioPagoEm: dataOpcional,
  numeroDi: textoOpcional(100),
  dataCi: dataOpcional,
  dataSiscargo: dataOpcional,
  dataIcms: dataOpcional,
  canalParametrizacao: z.enum(CANAIS_PARAMETRIZACAO).nullable().optional(),
  dataEncerramento: dataOpcional,
})

/** Colunas cuja mudança entra na auditoria (docs/07, seção 2.2). */
const AUDITADAS = ['numerarioEnviadoEm', 'numerarioPagoEm', 'numeroDi'] as const

async function atualizarProcesso(db: Leitor, ator: Ator, processoId: string, patch: z.output<typeof esquemaPatch>) {
  const atual = await exigirProcesso(db, processoId)
  const cotadosAtuais = (
    await db
      .selectFrom('processoFornecedoresCotados')
      .select('empresaId')
      .where('processoId', '=', processoId)
      .orderBy('ordem')
      .execute()
  ).map((c) => c.empresaId)

  if (patch.exportadorId && patch.exportadorId !== atual.exportadorId) {
    await exigirEmpresa(db, 'exportadorId', patch.exportadorId, 'exportador')
  }

  const cotadosNovos =
    patch.fornecedoresCotadosIds === undefined ? cotadosAtuais : [...new Set(patch.fornecedoresCotadosIds ?? [])]
  const incluidos = cotadosNovos.filter((f) => !cotadosAtuais.includes(f))
  const removidos = cotadosAtuais.filter((f) => !cotadosNovos.includes(f))
  for (const fornecedor of incluidos) {
    await exigirEmpresa(db, 'fornecedoresCotadosIds', fornecedor, 'fornecedor_frete')
  }

  // O fornecedor aceito precisa estar entre os cotados. Tirar a cotação do
  // aceito o desfaz (mesmo comportamento da tela).
  let freteId = patch.fornecedorFreteId
  if (freteId === undefined) {
    if (atual.fornecedorFreteId && removidos.includes(atual.fornecedorFreteId)) freteId = null
  } else if (freteId && freteId !== atual.fornecedorFreteId) {
    if (!cotadosNovos.includes(freteId)) throw invalido('fornecedorFreteId', 'fornecedor_nao_cotado')
    await exigirEmpresa(db, 'fornecedorFreteId', freteId, 'fornecedor_frete')
  } else if (freteId && removidos.includes(freteId)) {
    throw invalido('fornecedorFreteId', 'fornecedor_nao_cotado')
  }

  // Lista explícita: nada além disto chega ao banco.
  const mudou = diferencas(atual, {
    exportadorId: patch.exportadorId,
    fornecedorFreteId: freteId,
    referenciaCliente: patch.referenciaCliente,
    licencaImportacao: patch.licencaImportacao,
    tipoCarga: patch.tipoCarga,
    modal: patch.modal,
    navio: patch.navio,
    origem: patch.origem,
    destino: patch.destino,
    previsaoEmbarque: patch.previsaoEmbarque,
    previsaoChegada: patch.previsaoChegada,
    hblHawb: patch.hblHawb,
    conhecimentoEmbarque: patch.conhecimentoEmbarque,
    dataLiberacaoMapa: patch.dataLiberacaoMapa,
    dataChegada: patch.dataChegada,
    dataPresencaCarga: patch.dataPresencaCarga,
    numerarioEnviadoEm: patch.numerarioEnviadoEm,
    numerarioPagoEm: patch.numerarioPagoEm,
    numeroDi: patch.numeroDi,
    dataCi: patch.dataCi,
    dataSiscargo: patch.dataSiscargo,
    dataIcms: patch.dataIcms,
    canalParametrizacao: patch.canalParametrizacao,
    dataEncerramento: patch.dataEncerramento,
  })
  if (mudou) {
    await db.updateTable('processos').set(mudou.depois).where('id', '=', processoId).execute()
  }

  // Conjunto e ordem dos cotados: regrava só se mudou.
  if (cotadosNovos.join() !== cotadosAtuais.join()) {
    await db.deleteFrom('processoFornecedoresCotados').where('processoId', '=', processoId).execute()
    if (cotadosNovos.length > 0) {
      await db
        .insertInto('processoFornecedoresCotados')
        .values(cotadosNovos.map((empresaId, ordem) => ({ processoId, empresaId, ordem })))
        .execute()
    }
    if (!mudou) await tocarProcesso(db, processoId)
  }

  if (mudou) {
    const sensiveis = AUDITADAS.filter((c) => c in mudou.depois)
    if (sensiveis.length > 0) {
      await auditar(db, ator, {
        acao: 'processo.atualizado',
        entidade: 'processos',
        entidadeId: processoId,
        processoId,
        antes: Object.fromEntries(sensiveis.map((c) => [c, mudou.antes[c] ?? null])),
        depois: Object.fromEntries(sensiveis.map((c) => [c, mudou.depois[c] ?? null])),
      })
    }
  }
}

const esquemaProduto = z.strictObject({
  nome: textoLivre(300),
  quantidade,
  unidadeMedida: z.enum(UNIDADES_MEDIDA),
})

const esquemaComentario = z.strictObject({
  texto: textoObrigatorio(5000),
  visivelNoPortal: z.boolean().default(false),
  estagio: z.enum(PI_STATUSES).nullable().optional(),
})

const esquemaComentarioPatch = z.strictObject({
  texto: textoObrigatorio(5000).optional(),
  visivelNoPortal: z.boolean().optional(),
})

type Item<C extends string> = { Params: { id: string } & Record<C, string> }

export function rotasProcessos(app: FastifyInstance, db: Kysely<Banco>): void {
  /** Executa a escrita e devolve o PI atualizado, na mesma transação. */
  const gravar = (processoId: string, escrita: (trx: Kysely<Banco>) => Promise<unknown>) =>
    db.transaction().execute(async (trx) => {
      await escrita(trx)
      return carregarProcesso(trx, processoId)
    })

  const lerConsistente = <T>(leitura: (trx: Kysely<Banco>) => Promise<T>) =>
    db.transaction().setIsolationLevel('repeatable read').execute(leitura)

  app.get('/processos', () => lerConsistente((trx) => carregarProcessos(trx)))

  app.get<{ Params: { id: string } }>('/processos/:id', (req) =>
    lerConsistente((trx) => carregarProcesso(trx, parametroId(req.params.id))),
  )

  app.post('/processos', async (req, reply) => {
    const dados = validar(esquemaCriar, req.body)
    const ator = atorDe(req)
    const processo = await db.transaction().execute(async (trx) => {
      await exigirEmpresa(trx, 'clienteId', dados.clienteId, 'cliente')
      // O número `PI-{n}` vem do gatilho (tabela `pi_contador`), na mesma
      // transação do INSERT: se algo falhar, o número volta (sem saltos).
      const novo = await trx
        .insertInto('processos')
        .values({ clienteId: dados.clienteId, modal: dados.modal })
        .returning(['id', 'numero'])
        .executeTakeFirstOrThrow()
      await auditar(trx, ator, {
        acao: 'processo.criado',
        entidade: 'processos',
        entidadeId: novo.id,
        processoId: novo.id,
        depois: { numero: novo.numero, clienteId: dados.clienteId },
      })
      return carregarProcesso(trx, novo.id)
    })
    return reply.code(201).send(processo)
  })

  app.patch<{ Params: { id: string } }>('/processos/:id', (req) => {
    const processoId = parametroId(req.params.id)
    const patch = validar(esquemaPatch, req.body)
    const ator = atorDe(req)
    return gravar(processoId, (trx) => atualizarProcesso(trx, ator, processoId, patch))
  })

  app.post<{ Params: { id: string } }>('/processos/:id/status', (req) => {
    const processoId = parametroId(req.params.id)
    const { status } = validar(z.strictObject({ status: z.enum(PI_STATUSES) }), req.body)
    const ator = atorDe(req)
    return gravar(processoId, async (trx) => {
      const atual = await exigirProcesso(trx, processoId)
      if (atual.status === status) return
      await trx.updateTable('processos').set({ status }).where('id', '=', atual.id).execute()
      await auditar(trx, ator, {
        acao: 'processo.status_alterado',
        entidade: 'processos',
        entidadeId: atual.id,
        processoId: atual.id,
        antes: { status: atual.status },
        depois: { status },
      })
    })
  })

  // Produtos: exclusão real.

  const exigirProduto = async (trx: Kysely<Banco>, processoId: string, produtoId: string) => {
    const linha = await trx
      .selectFrom('processoProdutos')
      .select('id')
      .where('id', '=', produtoId)
      .where('processoId', '=', processoId)
      .executeTakeFirst()
    if (!linha) throw naoEncontrado()
  }

  app.post<{ Params: { id: string } }>('/processos/:id/produtos', async (req, reply) => {
    const processoId = parametroId(req.params.id)
    const dados = validar(esquemaProduto, req.body)
    const processo = await gravar(processoId, async (trx) => {
      await exigirProcesso(trx, processoId)
      const { ordem } = await trx
        .selectFrom('processoProdutos')
        .select(sql<number>`coalesce(max(ordem), 0) + 1`.as('ordem'))
        .where('processoId', '=', processoId)
        .executeTakeFirstOrThrow()
      await trx
        .insertInto('processoProdutos')
        .values({
          processoId,
          nome: dados.nome,
          quantidade: decimal(dados.quantidade, 3),
          unidadeMedida: dados.unidadeMedida,
          ordem,
        })
        .execute()
      await tocarProcesso(trx, processoId)
    })
    return reply.code(201).send(processo)
  })

  app.patch<Item<'produtoId'>>('/processos/:id/produtos/:produtoId', (req) => {
    const processoId = parametroId(req.params.id)
    const produtoId = parametroId(req.params.produtoId)
    const dados = validar(esquemaProduto.partial(), req.body)
    return gravar(processoId, async (trx) => {
      await exigirProcesso(trx, processoId)
      await exigirProduto(trx, processoId, produtoId)
      const colunas = {
        nome: dados.nome,
        quantidade: dados.quantidade === undefined ? undefined : decimal(dados.quantidade, 3),
        unidadeMedida: dados.unidadeMedida,
      }
      if (Object.values(colunas).every((v) => v === undefined)) return
      await trx.updateTable('processoProdutos').set(colunas).where('id', '=', produtoId).execute()
      await tocarProcesso(trx, processoId)
    })
  })

  app.delete<Item<'produtoId'>>('/processos/:id/produtos/:produtoId', (req) => {
    semCorpo(req.body)
    const processoId = parametroId(req.params.id)
    const produtoId = parametroId(req.params.produtoId)
    return gravar(processoId, async (trx) => {
      await exigirProcesso(trx, processoId)
      await exigirProduto(trx, processoId, produtoId)
      await trx.deleteFrom('processoProdutos').where('id', '=', produtoId).execute()
      await tocarProcesso(trx, processoId)
    })
  })

  // Comentários: soft delete. O autor vem da sessão, nunca do corpo.

  const exigirComentario = async (trx: Kysely<Banco>, processoId: string, comentarioId: string) => {
    const linha = await trx
      .selectFrom('comentarios')
      .selectAll()
      .where('id', '=', comentarioId)
      .where('processoId', '=', processoId)
      .where('ativo', '=', true)
      .executeTakeFirst()
    if (!linha) throw naoEncontrado()
    return linha
  }

  app.post<{ Params: { id: string } }>('/processos/:id/comentarios', async (req, reply) => {
    const processoId = parametroId(req.params.id)
    const dados = validar(esquemaComentario, req.body)
    const ator = atorDe(req)
    const processo = await gravar(processoId, async (trx) => {
      await exigirProcesso(trx, processoId)
      const criado = await trx
        .insertInto('comentarios')
        .values({
          processoId,
          autor: ator.nome,
          usuarioId: ator.id,
          texto: dados.texto,
          visivelNoPortal: dados.visivelNoPortal,
          estagio: dados.estagio ?? null,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
      await tocarProcesso(trx, processoId)
      if (dados.visivelNoPortal) {
        await auditar(trx, ator, {
          acao: 'comentario.visibilidade_alterada',
          entidade: 'comentarios',
          entidadeId: criado.id,
          processoId,
          depois: { processoId, visivelNoPortal: true },
        })
      }
    })
    return reply.code(201).send(processo)
  })

  app.patch<Item<'comentarioId'>>('/processos/:id/comentarios/:comentarioId', (req) => {
    const processoId = parametroId(req.params.id)
    const comentarioId = parametroId(req.params.comentarioId)
    const dados = validar(esquemaComentarioPatch, req.body)
    const ator = atorDe(req)
    return gravar(processoId, async (trx) => {
      await exigirProcesso(trx, processoId)
      const atual = await exigirComentario(trx, processoId, comentarioId)
      const mudou = diferencas(
        { texto: atual.texto, visivelNoPortal: atual.visivelNoPortal },
        { texto: dados.texto, visivelNoPortal: dados.visivelNoPortal },
      )
      if (!mudou) return
      await trx.updateTable('comentarios').set(mudou.depois).where('id', '=', comentarioId).execute()
      await tocarProcesso(trx, processoId)
      if (mudou.depois.visivelNoPortal !== undefined) {
        await auditar(trx, ator, {
          acao: 'comentario.visibilidade_alterada',
          entidade: 'comentarios',
          entidadeId: comentarioId,
          processoId,
          antes: { processoId, visivelNoPortal: atual.visivelNoPortal },
          depois: { processoId, visivelNoPortal: mudou.depois.visivelNoPortal },
        })
      }
    })
  })

  app.delete<Item<'comentarioId'>>('/processos/:id/comentarios/:comentarioId', (req) => {
    semCorpo(req.body)
    const processoId = parametroId(req.params.id)
    const comentarioId = parametroId(req.params.comentarioId)
    return gravar(processoId, async (trx) => {
      await exigirProcesso(trx, processoId)
      await exigirComentario(trx, processoId, comentarioId)
      await trx.updateTable('comentarios').set({ ativo: false }).where('id', '=', comentarioId).execute()
      await tocarProcesso(trx, processoId)
    })
  })
}
