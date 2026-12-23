import { randomBytes } from 'node:crypto'
import type { Auth } from './auth.js'
import { textoConvite, type EnviarEmail } from './email.js'

/** Validade do link de convite (a recuperação de senha dura 1 hora). */
export const CONVITE_VALIDADE_MS = 7 * 24 * 3600 * 1000

/**
 * Cria a conta de acesso do convidado: sem senha conhecida (a credencial
 * guarda o hash de um valor aleatório que ninguém viu) e sem sessão. Quem
 * define a senha é o próprio convidado, pelo link do e-mail.
 */
export async function criarContaConvidada(auth: Auth, dados: { nome: string; email: string }): Promise<{ authId: string }> {
  const ctx = await auth.$context
  const conta = await ctx.internalAdapter.createUser({ name: dados.nome, email: dados.email, emailVerified: true }, { method: 'convite' })
  try {
    await ctx.internalAdapter.linkAccount({
      userId: conta.id,
      providerId: 'credential',
      accountId: conta.id,
      password: await ctx.password.hash(randomBytes(32).toString('base64url')),
    })
  } catch (erro) {
    await ctx.internalAdapter.deleteUser(conta.id).catch(() => {})
    throw erro
  }
  return { authId: conta.id }
}

export async function removerContaAuth(auth: Auth, authId: string): Promise<void> {
  await (await auth.$context).internalAdapter.deleteUser(authId).catch(() => {})
}

/**
 * Gera o token de definição de senha (o mesmo do fluxo de recuperação do
 * Better Auth: `POST /auth/reset-password` o consome, uso único) e envia o
 * e-mail. O token só existe no link do e-mail: nunca vai para log, resposta
 * ou auditoria. Devolve `false` se o envio falhar (a conta continua; o admin
 * pode usar "Esqueci minha senha" em nome do convidado).
 */
export async function enviarConvite(
  auth: Auth,
  enviarEmail: EnviarEmail,
  urlPublica: string,
  dados: { authId: string; email: string },
): Promise<boolean> {
  const ctx = await auth.$context
  const token = randomBytes(24).toString('base64url')
  await ctx.internalAdapter.createVerificationValue({
    identifier: `reset-password:${token}`,
    value: dados.authId,
    expiresAt: new Date(Date.now() + CONVITE_VALIDADE_MS),
  })
  const url = `${urlPublica}/redefinir-senha?token=${encodeURIComponent(token)}&convite=1`
  try {
    await enviarEmail({ tipo: 'convite', para: dados.email, ...textoConvite(url) })
    return true
  } catch {
    return false
  }
}

/** Encerra todas as sessões da conta (inativação, reset de senha). */
export async function encerrarSessoes(auth: Auth, authId: string): Promise<void> {
  await (await auth.$context).internalAdapter.deleteUserSessions(authId)
}
