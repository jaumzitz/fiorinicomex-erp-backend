// `GET /api/interno/processos/{id}/auditoria`: histórico do PI para a tela de
// logs (docs/07, seção 2.10). Só leitura; sessão plena como todas as rotas internas.
import type { FastifyInstance } from 'fastify'
import { sql, type Kysely } from 'kysely'
import { z } from 'zod'
import type { Banco } from '../banco/conexao.js'
import { invalido } from './erros.js'
import { exigirProcesso } from './processos.js'
import { parametroId, validar } from './validacao.js'

const LIMITE_PADRAO = 50
const LIMITE_MAXIMO = 100
const FUSO = 'America/Sao_Paulo'

const REGEX_CURSOR = /^[A-Za-z0-9_-]{20,120}$/
const REGEX_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const REGEX_INSTANTE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/

const esquemaConsulta = z
  .strictObject({
    acao: z.string().regex(/^[a-z_]+(\.[a-z_]+)*$/).max(80).optional(),
    de: z.iso.date().optional(),
    ate: z.iso.date().optional(),
    limite: z.coerce.number().int().min(1).max(LIMITE_MAXIMO).default(LIMITE_PADRAO),
    cursor: z.string().regex(REGEX_CURSOR).optional(),
  })
  .refine((q) => !q.de || !q.ate || q.de <= q.ate, { path: ['ate'], message: 'anterior_a_de' })

/** Cursor opaco: instante (microssegundos, UTC) e id do último item da página. */
function lerCursor(cursor: string): { instante: string; id: string } | null {
  try {
    const [instante, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|')
    return instante && id && REGEX_INSTANTE.test(instante) && REGEX_UUID.test(id) ? { instante, id } : null
  } catch {
    return null
  }
}

/** Chaves que nunca saem na leitura, mesmo que um dia alguém as grave por engano. */
const CHAVE_SENSIVEL = /senha|password|token|segredo|secret|totp|otp|codigo|hash|e-?mail|cpf|cnpj|telefone|iban|swift|agencia|conta|pix|authorization|cookie/i

function limpar(valor: unknown): unknown {
  if (Array.isArray(valor)) return valor.map(limpar)
  if (valor && typeof valor === 'object') {
    return Object.fromEntries(
      Object.entries(valor)
        .filter(([chave]) => !CHAVE_SENSIVEL.test(chave))
        .map(([chave, v]) => [chave, limpar(v)]),
    )
  }
  return valor
}

const igual = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Pares campo/antes/depois; `processoId` é só ligação interna e não aparece. */
function mudancas(antes: Record<string, unknown> | null, depois: Record<string, unknown> | null) {
  const a = (limpar(antes ?? {}) ?? {}) as Record<string, unknown>
  const d = (limpar(depois ?? {}) ?? {}) as Record<string, unknown>
  const campos = [...new Set([...Object.keys(a), ...Object.keys(d)])].filter((c) => c !== 'processoId')
  return campos
    .filter((campo) => !igual(a[campo], d[campo]))
    .map((campo) => ({ campo, antes: campo in a ? a[campo] : null, depois: campo in d ? d[campo] : null }))
}

export function rotasAuditoriaProcesso(app: FastifyInstance, db: Kysely<Banco>): void {
  app.get<{ Params: { id: string }; Querystring: unknown }>('/processos/:id/auditoria', async (req) => {
    const processoId = parametroId(req.params.id)
    const q = validar(esquemaConsulta, req.query)
    const cursor = q.cursor ? lerCursor(q.cursor) : null
    if (q.cursor && !cursor) throw invalido('cursor', 'invalido')
    await exigirProcesso(db, processoId)

    const linhas = await db
      .selectFrom('auditoria as a')
      .leftJoin('usuarios as u', 'u.id', 'a.usuarioId')
      .select([
        'a.id',
        'a.criadoEm',
        'a.acao',
        'a.entidade',
        'a.entidadeId',
        'a.grupo',
        'a.valorAnterior',
        'a.valorNovo',
        'a.usuarioId',
        'u.nome as autorNome',
        'u.papel as autorPapel',
        sql<string>`to_char(a.criado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as('instante'),
      ])
      .where('a.processoId', '=', processoId)
      .$if(q.acao !== undefined, (qb) => qb.where('a.acao', '=', q.acao!))
      .$if(q.de !== undefined, (qb) => qb.where(sql<boolean>`a.criado_em >= (${q.de}::date)::timestamp at time zone ${FUSO}`))
      .$if(q.ate !== undefined, (qb) =>
        qb.where(sql<boolean>`a.criado_em < ((${q.ate}::date) + 1)::timestamp at time zone ${FUSO}`),
      )
      .$if(cursor !== null, (qb) =>
        qb.where(sql<boolean>`(a.criado_em, a.id) < (${cursor!.instante}::timestamptz, ${cursor!.id}::uuid)`),
      )
      .orderBy('a.criadoEm', 'desc')
      .orderBy('a.id', 'desc')
      .limit(q.limite + 1)
      .execute()

    const pagina = linhas.slice(0, q.limite)
    const ultimo = pagina.at(-1)
    return {
      itens: pagina.map((l) => ({
        id: l.id,
        criadoEm: l.criadoEm.toISOString(),
        acao: l.acao,
        entidade: l.entidade,
        entidadeId: l.entidadeId,
        // Ação do sistema não tem autor. O papel é o da época da ação, quando gravado.
        autor: l.usuarioId
          ? { id: l.usuarioId, nome: l.autorNome ?? '', papel: l.grupo ?? l.autorPapel ?? 'admin' }
          : null,
        mudancas: mudancas(l.valorAnterior, l.valorNovo),
      })),
      proximoCursor:
        linhas.length > q.limite && ultimo ? Buffer.from(`${ultimo.instante}|${ultimo.id}`).toString('base64url') : null,
    }
  })
}
