import { sql, type Kysely } from 'kysely'
import type { Banco } from '../banco/conexao.js'
import type { Auth } from './auth.js'
import { registrarAuditoria } from './auditoria.js'
import { encerrarSessoes } from './convite.js'

export class ErroResgate extends Error {}

export interface PedidoResgate {
  email: string
  /** Apaga o TOTP e os códigos de recuperação: o usuário cadastra um novo no próximo acesso. */
  resetarTotp: boolean
  /** Nova senha (12 a 128 caracteres). Sem ela, a senha não muda. */
  novaSenha?: string
}

/**
 * Break-glass (docs/06, seção 2.7): devolve o acesso de uma conta interna que
 * perdeu o TOTP e/ou a senha. Só roda como script local, no servidor, por
 * quem tem o `.env` e o banco: nenhuma rota HTTP chama isto. Encerra todas as
 * sessões da conta e registra na auditoria (sem senha, sem segredo, sem
 * e-mail). A mensagem de erro não repete o e-mail digitado.
 */
export async function resgatarUsuario(db: Kysely<Banco>, auth: Auth, pedido: PedidoResgate): Promise<void> {
  if (!pedido.resetarTotp && pedido.novaSenha === undefined) {
    throw new ErroResgate('Nada a fazer: escolha resetar o TOTP, definir uma nova senha ou os dois.')
  }
  if (pedido.novaSenha !== undefined && (pedido.novaSenha.length < 12 || pedido.novaSenha.length > 128)) {
    throw new ErroResgate('A senha precisa ter de 12 a 128 caracteres.')
  }
  const usuario = await db
    .selectFrom('usuarios')
    .select(['id', 'papel', 'authId', 'ativo'])
    .where(sql<string>`lower(email)`, '=', pedido.email.trim().toLowerCase())
    .executeTakeFirst()
  if (!usuario?.authId) throw new ErroResgate('Usuário não encontrado (ou sem conta de acesso).')

  const ctx = await auth.$context
  if (pedido.novaSenha !== undefined) {
    await ctx.internalAdapter.updatePassword(usuario.authId, await ctx.password.hash(pedido.novaSenha))
  }
  if (pedido.resetarTotp) {
    await db.transaction().execute(async (trx) => {
      await sql`delete from auth_dois_fatores where user_id = ${usuario.authId}`.execute(trx)
      await sql`update auth_usuario set two_factor_enabled = false where id = ${usuario.authId}`.execute(trx)
    })
  }
  await encerrarSessoes(auth, usuario.authId)
  await registrarAuditoria(db, {
    usuarioId: null,
    grupo: null,
    acao: 'auth.resgate',
    entidade: 'usuarios',
    entidadeId: usuario.id,
    valorNovo: { origem: 'script_local', totpResetado: pedido.resetarTotp, senhaRedefinida: pedido.novaSenha !== undefined },
  })
}
