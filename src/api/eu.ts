import type { FastifyInstance } from 'fastify'
import type { Kysely } from 'kysely'
import { ErroApi } from './erros.js'
import type { Banco } from '../banco/conexao.js'

/**
 * GET /api/interno/eu: o `Usuario` da sessão (docs/07, seção 2.1). Passa pelo
 * guarda de sessão do app (sessão plena, TOTP concluído, usuário ativo).
 */
export function registrarEu(app: FastifyInstance, db: Kysely<Banco>) {
  app.get('/api/interno/eu', async (req) => {
    const sessao = req.usuario
    if (!sessao) throw new ErroApi(401, 'nao_autenticado', 'Sessão ausente ou expirada.')
    const u = await db
      .selectFrom('usuarios')
      .select(['id', 'nome', 'email', 'cargo', 'criadoEm', 'ativo', 'papel'])
      .where('id', '=', sessao.id)
      .executeTakeFirst()
    if (!u?.ativo) throw new ErroApi(401, 'nao_autenticado', 'Sessão ausente ou expirada.')
    return {
      id: u.id,
      nome: u.nome,
      email: u.email,
      ...(u.cargo ? { cargo: u.cargo } : {}),
      criadoEm: u.criadoEm.toISOString(),
      ativo: u.ativo,
      papel: u.papel,
    }
  })
}
