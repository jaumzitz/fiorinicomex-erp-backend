import type { Kysely } from 'kysely'
import { z } from 'zod'
import type { Banco, PapelUsuario } from '../banco/conexao.js'
import type { Auth } from './auth.js'
import { registrarAuditoria } from './auditoria.js'

const entrada = z.object({
  nome: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().min(3).max(254).email(),
  senha: z.string().min(12).max(128),
  cargo: z.string().trim().min(1).max(120).optional(),
})

export class ErroCriarUsuario extends Error {}

/**
 * Cria a conta de acesso (Better Auth) e o usuário do negócio (`usuarios`),
 * ligados por `auth_id`. Não passa pelo sign-up público (desligado): usa o
 * contexto interno. O TOTP é cadastrado pelo próprio usuário no primeiro
 * login. Mensagens de erro não repetem e-mail nem senha.
 */
export async function criarUsuarioInterno(
  db: Kysely<Banco>,
  auth: Auth,
  dados: { nome: string; email: string; senha: string; cargo?: string },
  papel: PapelUsuario,
): Promise<{ id: string }> {
  const r = entrada.safeParse(dados)
  if (!r.success) {
    const campos = [...new Set(r.error.issues.map((i) => String(i.path[0])))].join(', ')
    throw new ErroCriarUsuario(`Dados inválidos: ${campos} (a senha tem de ter de 12 a 128 caracteres).`)
  }
  const { nome, email, senha, cargo } = r.data

  const existe = await db
    .selectFrom('usuarios')
    .select('id')
    .where((eb) => eb(eb.fn('lower', ['email']), '=', email))
    .executeTakeFirst()
  if (existe) throw new ErroCriarUsuario('Já existe um usuário com este e-mail.')

  const ctx = await auth.$context
  const contaAuth = await ctx.internalAdapter.createUser({ name: nome, email, emailVerified: true }, { method: 'admin' })
  try {
    await ctx.internalAdapter.linkAccount({
      userId: contaAuth.id,
      providerId: 'credential',
      accountId: contaAuth.id,
      password: await ctx.password.hash(senha),
    })
    const linha = await db
      .insertInto('usuarios')
      .values({ nome, email, cargo: cargo ?? null, authId: contaAuth.id, papel })
      .returning('id')
      .executeTakeFirstOrThrow()
    await registrarAuditoria(db, {
      usuarioId: linha.id,
      grupo: papel,
      acao: 'usuario.criado',
      entidade: 'usuarios',
      entidadeId: linha.id,
      valorNovo: { papel },
    })
    return { id: linha.id }
  } catch (e) {
    // Desfaz a conta de acesso (apaga também conta e sessões em cascata).
    await ctx.internalAdapter.deleteUser(contaAuth.id).catch(() => {})
    if (e instanceof ErroCriarUsuario) throw e
    throw new ErroCriarUsuario('Não foi possível criar o usuário.')
  }
}
