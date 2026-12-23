import type { Kysely } from 'kysely'
import type { Banco } from '../banco/conexao.js'
import { SESSAO_ABSOLUTA_MS, type Auth, type UsuarioSessao } from './auth.js'

export type ResultadoSessao =
  | { tipo: 'ok'; usuario: UsuarioSessao; sessaoId: string }
  | { tipo: 'nao_autenticado' }
  | { tipo: 'totp_pendente' }

/**
 * Resolve a sessão do pedido. Papel, nome e `ativo` são lidos do banco a cada
 * request (docs/06, seção 1.1): inativar o usuário vale na hora. Sessão sem o
 * segundo fator concluído nunca passa (docs/07, seção 2.1).
 */
export async function resolverSessao(auth: Auth, db: Kysely<Banco>, headers: Headers): Promise<ResultadoSessao> {
  let dados
  try {
    dados = await auth.api.getSession({ headers, query: { disableCookieCache: true } })
  } catch {
    return { tipo: 'nao_autenticado' }
  }
  if (!dados) return { tipo: 'nao_autenticado' }
  // Teto absoluto, além da expiração por inatividade.
  if (Date.now() - new Date(dados.session.createdAt).getTime() > SESSAO_ABSOLUTA_MS) {
    return { tipo: 'nao_autenticado' }
  }
  const linha = await db
    .selectFrom('usuarios')
    .select(['id', 'nome', 'email', 'papel', 'ativo'])
    .where('authId', '=', dados.user.id)
    .executeTakeFirst()
  if (!linha?.ativo) return { tipo: 'nao_autenticado' }
  if (dados.user.twoFactorEnabled !== true) return { tipo: 'totp_pendente' }
  return {
    tipo: 'ok',
    sessaoId: dados.session.id,
    usuario: { id: linha.id, authId: dados.user.id, nome: linha.nome, email: linha.email, papel: linha.papel },
  }
}
