// Catálogo de tributos: soft delete (`ativo`), identificado por `id`.
import type { FastifyInstance } from 'fastify'
import { sql, type Kysely, type Selectable } from 'kysely'
import { z } from 'zod'
import type { Banco } from '../banco/conexao.js'
import type { TributoCatalogo } from '../dominio.js'
import { atorDe, auditar, type Ator } from './auditoria.js'
import { naoEncontrado, violouUnico } from './erros.js'
import { parametroId, semCorpo, textoObrigatorio, validar } from './validacao.js'

type Rota = { Params: { id: string } }

const paraTributo = (t: Selectable<Banco['tributosCatalogo']>): TributoCatalogo => ({
  id: t.id,
  nome: t.nome,
  ativo: t.ativo,
  padrao: t.padrao,
})

async function exigirTributo(db: Kysely<Banco>, tributoId: string) {
  const linha = await db.selectFrom('tributosCatalogo').selectAll().where('id', '=', tributoId).forUpdate().executeTakeFirst()
  if (!linha) throw naoEncontrado()
  return linha
}

const porNome = (db: Kysely<Banco>, nome: string) =>
  db
    .selectFrom('tributosCatalogo')
    .selectAll()
    // Mesma expressão do índice único `tributos_catalogo_nome_unico_idx`.
    .where(sql<string>`lower(nome)`, '=', sql<string>`lower(${nome})`)
    .forUpdate()
    .executeTakeFirst()

export function rotasTributos(app: FastifyInstance, db: Kysely<Banco>): void {
  app.get('/tributos-catalogo', async () => {
    const linhas = await db.selectFrom('tributosCatalogo').selectAll().orderBy('ordem').execute()
    return linhas.map(paraTributo)
  })

  /** Reativa o item inativo de mesmo nome (200); um item ativo não muda (200). */
  async function criarOuReativar(ator: Ator, dados: { nome: string; padrao: boolean }) {
    return db.transaction().execute(async (trx) => {
      const existente = await porNome(trx, dados.nome)
      if (existente) {
        if (!existente.ativo) {
          await trx.updateTable('tributosCatalogo').set({ ativo: true }).where('id', '=', existente.id).execute()
          await auditar(trx, ator, { acao: 'tributo_catalogo.reativado', entidade: 'tributos_catalogo', entidadeId: existente.id })
        }
        return { criado: false, tributo: paraTributo(await exigirTributo(trx, existente.id)) }
      }
      const novo = await trx
        .insertInto('tributosCatalogo')
        .values({ nome: dados.nome, padrao: dados.padrao })
        .returningAll()
        .executeTakeFirstOrThrow()
      await auditar(trx, ator, {
        acao: 'tributo_catalogo.criado',
        entidade: 'tributos_catalogo',
        entidadeId: novo.id,
        depois: { nome: novo.nome, padrao: novo.padrao },
      })
      return { criado: true, tributo: paraTributo(novo) }
    })
  }

  app.post('/tributos-catalogo', async (req, reply) => {
    const dados = validar(z.strictObject({ nome: textoObrigatorio(200), padrao: z.boolean().default(false) }), req.body)
    const ator = atorDe(req)
    let resultado
    try {
      resultado = await criarOuReativar(ator, dados)
    } catch (erro) {
      // Duas criações simultâneas do mesmo nome: a segunda reaproveita a primeira.
      if (!violouUnico(erro)) throw erro
      resultado = await criarOuReativar(ator, dados)
    }
    return reply.code(resultado.criado ? 201 : 200).send(resultado.tributo)
  })

  const alterar = (req: { params: { id: string } }, campos: { ativo?: boolean; padrao?: boolean }, acao: string) => {
    const tributoId = parametroId(req.params.id)
    return { tributoId, campos, acao }
  }

  const executar = (ator: Ator, alvo: ReturnType<typeof alterar>) =>
    db.transaction().execute(async (trx) => {
      const atual = await exigirTributo(trx, alvo.tributoId)
      const mudou = Object.entries(alvo.campos).filter(([k, v]) => v !== undefined && atual[k as 'ativo' | 'padrao'] !== v)
      if (mudou.length > 0) {
        await trx.updateTable('tributosCatalogo').set(alvo.campos).where('id', '=', alvo.tributoId).execute()
        await auditar(trx, ator, {
          acao: alvo.acao,
          entidade: 'tributos_catalogo',
          entidadeId: alvo.tributoId,
          antes: Object.fromEntries(mudou.map(([k]) => [k, atual[k as 'ativo' | 'padrao']])),
          depois: Object.fromEntries(mudou),
        })
      }
      return paraTributo(await exigirTributo(trx, alvo.tributoId))
    })

  // Renomear fica fora (o nome identifica o item nas telas): `nome` no corpo é 422.
  app.patch<Rota>('/tributos-catalogo/:id', (req) => {
    const { padrao } = validar(z.strictObject({ padrao: z.boolean().optional() }), req.body)
    return executar(atorDe(req), alterar(req, { padrao }, 'tributo_catalogo.atualizado'))
  })

  app.post<Rota>('/tributos-catalogo/:id/inativar', (req) => {
    semCorpo(req.body)
    return executar(atorDe(req), alterar(req, { ativo: false }, 'tributo_catalogo.inativado'))
  })

  app.post<Rota>('/tributos-catalogo/:id/reativar', (req) => {
    semCorpo(req.body)
    return executar(atorDe(req), alterar(req, { ativo: true }, 'tributo_catalogo.reativado'))
  })
}
