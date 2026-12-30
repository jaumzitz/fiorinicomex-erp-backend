import { betterAuth } from 'better-auth'
import { twoFactor } from 'better-auth/plugins'
import type { Kysely } from 'kysely'
import type { Banco, PapelUsuario } from '../banco/conexao.js'
import type { ConfigServidor } from '../config.js'
import { textoRedefinicao, type EnviarEmail } from './email.js'

/** Tamanho da sessão: inatividade (renovada em uso) e teto absoluto. */
export const SESSAO_INATIVIDADE_SEG = 7 * 24 * 3600
export const SESSAO_ABSOLUTA_MS = 30 * 24 * 3600 * 1000

export interface UsuarioSessao {
  id: string
  authId: string
  nome: string
  email: string
  papel: PapelUsuario
}

export interface OpcoesAuth {
  db: Kysely<Banco>
  config: Pick<ConfigServidor, 'BETTER_AUTH_SECRET' | 'URL_PUBLICA' | 'ORIGENS_PERMITIDAS' | 'COOKIE_SEGURO'>
  enviarEmail: EnviarEmail
}

/** Os nomes dos cookies que o Better Auth usa, todos `__Host-` (Secure, Path=/, sem Domain). */
function cookies(seguro: boolean) {
  const nomes = ['session_token', 'session_data', 'account_data', 'dont_remember', 'two_factor', 'trust_device'] as const
  return Object.fromEntries(
    nomes.map((n) => [
      n,
      {
        name: `${seguro ? '__Host-' : ''}netuno.${n}`,
        attributes: { httpOnly: true, secure: seguro, sameSite: 'strict' as const, path: '/' },
      },
    ]),
  )
}

export function criarAuth({ db, config, enviarEmail }: OpcoesAuth) {
  return betterAuth({
    appName: 'Netuno ERP',
    baseURL: config.URL_PUBLICA,
    secret: config.BETTER_AUTH_SECRET,
    // Kysely com CamelCasePlugin: os campos camelCase do Better Auth viram
    // snake_case e os modelos abaixo viram `auth_*` (migração 20261222).
    database: { db, type: 'postgres' },
    trustedOrigins: [config.URL_PUBLICA, ...config.ORIGENS_PERMITIDAS],
    telemetry: { enabled: false },
    logger: {
      level: 'error',
      // Só nível e mensagem: os argumentos extras podem carregar dado de usuário.
      log: (nivel, mensagem) => console.error(`[auth] ${nivel}: ${String(mensagem).slice(0, 200)}`),
    },
    user: { modelName: 'authUsuario' },
    session: {
      modelName: 'authSessao',
      expiresIn: SESSAO_INATIVIDADE_SEG,
      updateAge: 24 * 3600,
      cookieCache: { enabled: false },
    },
    account: { modelName: 'authConta', accountLinking: { enabled: false } },
    verification: { modelName: 'authVerificacao' },
    emailAndPassword: {
      enabled: true,
      // Sem auto-cadastro: contas só por script (primeiro admin) ou convite.
      disableSignUp: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      requireEmailVerification: false,
      autoSignIn: false,
      resetPasswordTokenExpiresIn: 3600,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        // Só para usuário ativo; a resposta da rota é igual nos dois casos.
        const ativo = await db
          .selectFrom('usuarios')
          .select('ativo')
          .where('authId', '=', user.id)
          .executeTakeFirst()
        if (!ativo?.ativo) return
        // Falha de envio não muda a resposta da rota (nem revela se a conta existe).
        try {
          await enviarEmail({ tipo: 'redefinicao_senha', para: user.email, ...textoRedefinicao(url) })
        } catch {
          // o transporte já registrou o código genérico
        }
      },
    },
    plugins: [
      twoFactor({
        issuer: 'Netuno ERP',
        twoFactorTable: 'authDoisFatores',
        totpOptions: { digits: 6, period: 30 },
        // Sem "confiar neste dispositivo": `trustDevice` é proibido no corpo (src/auth/rotas.ts).
      }),
    ],
    rateLimit: {
      enabled: true,
      storage: 'memory',
      window: 60,
      max: 30,
      customRules: {
        '/sign-in/email': { window: 60, max: 5 },
        '/request-password-reset': { window: 600, max: 5 },
        '/reset-password': { window: 600, max: 10 },
        '/reset-password/*': { window: 600, max: 10 },
        '/two-factor/verify-totp': { window: 60, max: 6 },
        '/two-factor/verify-backup-code': { window: 60, max: 6 },
        '/two-factor/enable': { window: 60, max: 6 },
      },
    },
    advanced: {
      useSecureCookies: false,
      // O IP vem do cabeçalho que a nossa rota define a partir de `req.ip`
      // (respeita TRUST_PROXY); o valor enviado pelo cliente é descartado.
      ipAddress: { ipAddressHeaders: ['x-netuno-ip'] },
      cookies: cookies(config.COOKIE_SEGURO),
    },
  })
}

export type Auth = ReturnType<typeof criarAuth>
