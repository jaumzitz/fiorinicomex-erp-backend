// Numerário (0 ou 1 por PI): `nao_liberado` -> `liberado` -> `pago`. Só o
// rascunho pode ser editado ou excluído. Toda rota devolve o PI completo.
import type { FastifyInstance } from 'fastify'
import type { Kysely } from 'kysely'
import { z } from 'zod'
import type { Banco } from '../banco/conexao.js'
import { hoje, type NumerarioStatus, type ProcessoImportacao } from '../dominio.js'
import { atorDe, auditar, type Ator } from './auditoria.js'
import { conflito, naoEncontrado } from './erros.js'
import { carregarProcesso, exigirProcesso, tocarProcesso } from './processos.js'
import { cambio, dataOpcional, decimal, dinheiro, parametroId, semCorpo, textoLivre, validar } from './validacao.js'

const esquemaRascunho = z.strictObject({
  invoice: textoLivre(100),
  cotacaoMoeda: cambio,
  tributos: z.array(z.strictObject({ descricao: textoLivre(200), valor: dinheiro })).max(200),
})

const buscar = (db: Kysely<Banco>, processoId: string) =>
  db.selectFrom('numerarios').selectAll().where('processoId', '=', processoId).executeTakeFirst()

async function exigirStatus(db: Kysely<Banco>, processoId: string, aceitos: NumerarioStatus[]) {
  const numerario = await buscar(db, processoId)
  if (!numerario) throw naoEncontrado()
  if (!aceitos.includes(numerario.status)) {
    throw conflito('transicao_invalida', 'O estado do numerário não permite esta operação.')
  }
  return numerario
}

async function gravarRascunho(
  db: Kysely<Banco>,
  ator: Ator,
  processoId: string,
  dados: z.output<typeof esquemaRascunho>,
): Promise<{ criado: boolean }> {
  await exigirProcesso(db, processoId)
  const existente = await buscar(db, processoId)
  if (existente && existente.status !== 'nao_liberado') {
    throw conflito('transicao_invalida', 'Só o numerário em digitação pode ser alterado.')
  }
  const campos = { invoice: dados.invoice, cotacaoMoeda: decimal(dados.cotacaoMoeda, 4) }
  let numerarioId: string
  if (existente) {
    numerarioId = existente.id
    await db.updateTable('numerarios').set(campos).where('id', '=', numerarioId).execute()
    await db.deleteFrom('numerarioTributos').where('numerarioId', '=', numerarioId).execute()
  } else {
    numerarioId = (
      await db.insertInto('numerarios').values({ processoId, ...campos }).returning('id').executeTakeFirstOrThrow()
    ).id
  }

  // FK opcional para o catálogo (relatórios por tipo), pelo nome sem diferenciar maiúsculas.
  const catalogo = await db.selectFrom('tributosCatalogo').select(['id', 'nome']).execute()
  const chave = (nome: string) => nome.toLocaleLowerCase('pt-BR')
  const porNome = new Map(catalogo.map((t) => [chave(t.nome), t.id]))
  if (dados.tributos.length > 0) {
    await db
      .insertInto('numerarioTributos')
      .values(
        dados.tributos.map((item, ordem) => ({
          numerarioId,
          descricao: item.descricao,
          valor: decimal(item.valor, 2),
          tributoCatalogoId: porNome.get(chave(item.descricao)) ?? null,
          ordem,
        })),
      )
      .execute()
  }
  await tocarProcesso(db, processoId)

  await auditar(db, ator, {
    acao: 'numerario.gravado',
    entidade: 'processos',
    entidadeId: processoId,
    processoId,
    depois: dados,
  })
  return { criado: !existente }
}

type Rota = { Params: { id: string } }

export function rotasNumerario(app: FastifyInstance, db: Kysely<Banco>): void {
  const base = '/processos/:id/numerario'

  app.put<Rota>(base, async (req, reply) => {
    const processoId = parametroId(req.params.id)
    const dados = validar(esquemaRascunho, req.body)
    const ator = atorDe(req)
    const { criado, processo } = await db.transaction().execute(async (trx) => {
      const resultado = await gravarRascunho(trx, ator, processoId, dados)
      return { ...resultado, processo: await carregarProcesso(trx, processoId) }
    })
    return reply.code(criado ? 201 : 200).send(processo)
  })

  /** Escrita auditada seguida do PI atualizado, na mesma transação. */
  const acao = (
    req: { params: { id: string } },
    ator: Ator,
    nome: string,
    escrita: (trx: Kysely<Banco>, processoId: string) => Promise<Record<string, unknown> | undefined>,
  ): Promise<ProcessoImportacao> => {
    const processoId = parametroId(req.params.id)
    return db.transaction().execute(async (trx) => {
      await exigirProcesso(trx, processoId)
      const depois = await escrita(trx, processoId)
      if (depois) {
        await auditar(trx, ator, { acao: nome, entidade: 'processos', entidadeId: processoId, processoId, depois })
        await tocarProcesso(trx, processoId)
      }
      return carregarProcesso(trx, processoId)
    })
  }

  const mudarStatus = async (trx: Kysely<Banco>, numerarioId: string, status: NumerarioStatus) => {
    await trx.updateTable('numerarios').set({ status }).where('id', '=', numerarioId).execute()
    return { status }
  }

  app.delete<Rota>(base, (req) => {
    semCorpo(req.body)
    return acao(req, atorDe(req), 'numerario.excluido', async (trx, processoId) => {
      const numerario = await exigirStatus(trx, processoId, ['nao_liberado'])
      const excluido = (await carregarProcesso(trx, processoId)).numerario
      await trx.deleteFrom('numerarios').where('id', '=', numerario.id).execute()
      return { excluido: excluido ?? null }
    })
  })

  app.post<Rota>(`${base}/liberar`, (req) => {
    semCorpo(req.body)
    return acao(req, atorDe(req), 'numerario.liberado', async (trx, processoId) => {
      const numerario = await exigirStatus(trx, processoId, ['nao_liberado'])
      return mudarStatus(trx, numerario.id, 'liberado')
    })
  })

  app.post<Rota>(`${base}/desfazer-liberacao`, (req) => {
    semCorpo(req.body)
    return acao(req, atorDe(req), 'numerario.liberacao_desfeita', async (trx, processoId) => {
      const numerario = await exigirStatus(trx, processoId, ['liberado'])
      return mudarStatus(trx, numerario.id, 'nao_liberado')
    })
  })

  app.post<Rota>(`${base}/registrar-pagamento`, (req) => {
    const dados = validar(z.strictObject({ numerarioPagoEm: dataOpcional }), req.body)
    return acao(req, atorDe(req), 'numerario.pago', async (trx, processoId) => {
      const numerario = await exigirStatus(trx, processoId, ['liberado'])
      const processo = await exigirProcesso(trx, processoId)
      const pagoEm = dados.numerarioPagoEm ?? processo.numerarioPagoEm ?? hoje()
      await trx.updateTable('processos').set({ numerarioPagoEm: pagoEm }).where('id', '=', processo.id).execute()
      return { ...(await mudarStatus(trx, numerario.id, 'pago')), numerarioPagoEm: pagoEm }
    })
  })

  // Fase 1: só registra a data; o e-mail é enviado à mão (docs/07, seção 2.2).
  app.post<Rota>(`${base}/enviar`, (req) => {
    semCorpo(req.body)
    return acao(req, atorDe(req), 'numerario.enviado', async (trx, processoId) => {
      await exigirStatus(trx, processoId, ['liberado', 'pago'])
      const processo = await exigirProcesso(trx, processoId)
      if (processo.numerarioEnviadoEm) return undefined
      const enviadoEm = hoje()
      await trx.updateTable('processos').set({ numerarioEnviadoEm: enviadoEm }).where('id', '=', processo.id).execute()
      return { numerarioEnviadoEm: enviadoEm }
    })
  })
}
