import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Kysely } from 'kysely'
import { z } from 'zod'
import { ErroApi } from '../api/erros.js'
import type { Banco } from '../banco/conexao.js'
import type { Auth } from './auth.js'
import { registrarAuditoria } from './auditoria.js'
import { TentativasLogin } from './tentativas.js'

const email = z.string().trim().min(3).max(254).email()
const senhaEntrada = z.string().min(1).max(128)
const codigo = z.string().min(1).max(64)

/**
 * Só estas rotas do Better Auth ficam expostas. Todo o resto (sign-up,
 * update-user, change-email, two-factor/disable, ...) responde 404: a conta é
 * criada por script ou convite e o TOTP não se desliga. Cada corpo é `strict`:
 * campo a mais (inclusive `trustDevice`) é recusado com 422.
 */
const ROTAS_POST = {
  '/sign-in/email': z.strictObject({ email, password: senhaEntrada }),
  '/sign-out': z.strictObject({}),
  '/two-factor/enable': z.strictObject({ password: senhaEntrada }),
  '/two-factor/verify-totp': z.strictObject({ code: codigo }),
  '/two-factor/verify-backup-code': z.strictObject({ code: codigo }),
  '/request-password-reset': z.strictObject({ email, redirectTo: z.string().url().max(500) }),
  '/reset-password': z.strictObject({ token: z.string().min(1).max(200), newPassword: z.string().min(1).max(128) }),
} as const

type RotaPost = keyof typeof ROTAS_POST

// Mesma ordem de chaves da resposta do Better Auth: o corpo é idêntico byte a byte.
const RESPOSTA_CREDENCIAL_INVALIDA = { message: 'Invalid email or password', code: 'INVALID_EMAIL_OR_PASSWORD' }
const MENSAGEM_LIMITE = 'Muitas tentativas. Tente novamente mais tarde.'

export interface OpcoesRotasAuth {
  db: Kysely<Banco>
  auth: Auth
  urlPublica: string
  tentativas?: TentativasLogin
}

function cabecalhos(req: FastifyRequest, comCorpo: boolean): Headers {
  const h = new Headers()
  for (const [nome, valor] of Object.entries(req.headers)) {
    if (valor === undefined) continue
    const n = nome.toLowerCase()
    if (['host', 'content-length', 'connection', 'transfer-encoding', 'content-type'].includes(n)) continue
    // O IP é definido por nós; X-Forwarded-* do cliente não vale como base de URL.
    if (n === 'x-netuno-ip' || n.startsWith('x-forwarded-')) continue
    h.set(nome, Array.isArray(valor) ? valor.join(', ') : valor)
  }
  if (comCorpo) h.set('content-type', 'application/json')
  h.set('x-netuno-ip', req.ip)
  return h
}

/** Cabeçalhos da requisição como `Headers`, para consultar a sessão fora da rota de auth. */
export function cabecalhosDe(req: FastifyRequest): Headers {
  return cabecalhos(req, false)
}

async function usuarioPorEmail(db: Kysely<Banco>, e: string) {
  return db
    .selectFrom('usuarios')
    .select(['id', 'papel', 'ativo'])
    .where((eb) => eb(eb.fn('lower', ['email']), '=', e.trim().toLowerCase()))
    .executeTakeFirst()
}

async function usuarioPorAuthId(db: Kysely<Banco>, authId: string | undefined | null) {
  if (!authId) return undefined
  return db.selectFrom('usuarios').select(['id', 'papel']).where('authId', '=', authId).executeTakeFirst()
}

/** Usuário do desafio do segundo fator (cookie `two_factor` -> verificação), só para atribuir a falha na auditoria. */
async function authIdDoDesafio(auth: Auth, req: FastifyRequest): Promise<string | undefined> {
  const bruto = String(req.headers.cookie ?? '')
    .split(';')
    .map((p) => p.trim())
    .find((p) => /^(__Host-)?netuno\.two_factor=/.test(p))
  if (!bruto) return undefined
  try {
    const valor = decodeURIComponent(bruto.slice(bruto.indexOf('=') + 1))
    const identificador = valor.slice(0, valor.lastIndexOf('.'))
    if (!identificador) return undefined
    const v = await (await auth.$context).internalAdapter.findVerificationValue(identificador)
    return v?.value
  } catch {
    return undefined
  }
}

export function registrarRotasAuth(app: FastifyInstance, { db, auth, urlPublica, tentativas }: OpcoesRotasAuth) {
  const limiteLogin = tentativas ?? new TentativasLogin()

  async function auditar(
    req: FastifyRequest,
    acao: string,
    quem: { id: string; papel: 'admin' | 'desenvolvedor' } | undefined,
    valor?: Record<string, unknown>,
  ) {
    try {
      await registrarAuditoria(db, {
        usuarioId: quem?.id ?? null,
        grupo: quem?.papel ?? null,
        acao,
        entidade: 'auth',
        entidadeId: quem?.id ?? null,
        valorNovo: valor ?? null,
        ip: req.ip,
      })
    } catch {
      // A auditoria não derruba o login, mas a falha precisa aparecer (sem dados).
      req.log.error({ acao }, 'falha ao gravar auditoria de autenticação')
    }
  }

  app.route({
    method: ['GET', 'POST'],
    url: '/api/auth/*',
    config: { publica: true },
    handler: async (req, reply) => {
      const caminho = req.url.split('?')[0]!.slice('/api/auth'.length)
      const ehPost = req.method === 'POST'
      const ehRedefinicaoGet = req.method === 'GET' && /^\/reset-password\/[^/]{1,200}$/.test(caminho)

      let corpo: Record<string, string> | undefined
      if (ehPost) {
        const esquema = ROTAS_POST[caminho as RotaPost]
        if (!esquema) throw new ErroApi(404, 'nao_encontrado', 'Recurso não encontrado.')
        const r = esquema.safeParse(req.body ?? {})
        if (!r.success) {
          const campos = [...new Set(r.error.issues.flatMap((i) => (i.path.length ? [String(i.path[0])] : [])))].map(
            (campo) => ({ campo, motivo: 'invalido' }),
          )
          throw new ErroApi(422, 'validacao', 'Corpo inválido.', campos)
        }
        corpo = r.data as Record<string, string>
      } else if (!ehRedefinicaoGet) {
        throw new ErroApi(404, 'nao_encontrado', 'Recurso não encontrado.')
      }

      // Quem é, antes da chamada (o logout e o TOTP mudam a sessão).
      let antes: Awaited<ReturnType<Auth['api']['getSession']>> = null
      if (['/sign-out', '/two-factor/enable', '/two-factor/verify-totp', '/two-factor/verify-backup-code'].includes(caminho)) {
        antes = await auth.api.getSession({ headers: cabecalhos(req, false) }).catch(() => null)
      }

      const emailLogin = caminho === '/sign-in/email' ? corpo!.email! : undefined

      if (emailLogin) {
        const espera = limiteLogin.espera(emailLogin)
        if (espera > 0) {
          const u = await usuarioPorEmail(db, emailLogin)
          await auditar(req, 'auth.login_bloqueado', u)
          reply.header('Retry-After', String(espera))
          throw new ErroApi(429, 'limite_excedido', MENSAGEM_LIMITE)
        }
        const u = await usuarioPorEmail(db, emailLogin)
        if (u && !u.ativo) {
          // Mesma resposta de senha errada. O hash fictício iguala o tempo.
          await (await auth.$context).password.hash('senha-ficticia-para-igualar-tempo')
          limiteLogin.falhou(emailLogin)
          await auditar(req, 'auth.login_falhou', u, { motivo: 'usuario_inativo' })
          return reply.code(401).send(RESPOSTA_CREDENCIAL_INVALIDA)
        }
      }

      const url = new URL(req.url, urlPublica)
      const resposta = await auth.handler(
        new Request(url, {
          method: req.method,
          headers: cabecalhos(req, ehPost),
          body: ehPost ? JSON.stringify(corpo) : undefined,
          redirect: 'manual',
        }),
      )

      const texto = await resposta.text()
      let json: Record<string, unknown> | undefined
      try {
        const bruto: unknown = texto ? JSON.parse(texto) : undefined
        if (bruto && typeof bruto === 'object' && !Array.isArray(bruto)) json = bruto as Record<string, unknown>
      } catch {
        json = undefined
      }
      const ok = resposta.status >= 200 && resposta.status < 300
      const codigoErro = typeof json?.code === 'string' ? json.code : undefined

      // Auditoria e limites por conta.
      const authIdResposta = (json?.user as { id?: string } | undefined)?.id
      if (resposta.status === 429) {
        await auditar(req, 'auth.limite_excedido', undefined, { rota: caminho })
      } else if (emailLogin) {
        const u = await usuarioPorEmail(db, emailLogin)
        if (ok) {
          limiteLogin.acertou(emailLogin)
          await auditar(req, 'auth.senha_ok', u, { segundoFator: json?.twoFactorRedirect === true })
        } else {
          limiteLogin.falhou(emailLogin)
          await auditar(req, 'auth.login_falhou', u, { motivo: codigoErro ?? `http_${resposta.status}` })
        }
      } else if (caminho === '/sign-out') {
        await auditar(req, 'auth.logout', await usuarioPorAuthId(db, antes?.user.id))
      } else if (caminho === '/two-factor/enable' && ok) {
        await auditar(req, 'auth.totp_cadastro_iniciado', await usuarioPorAuthId(db, antes?.user.id))
      } else if (caminho === '/two-factor/verify-totp' || caminho === '/two-factor/verify-backup-code') {
        const quem = await usuarioPorAuthId(db, authIdResposta ?? antes?.user.id ?? (ok ? undefined : await authIdDoDesafio(auth, req)))
        const totp = caminho === '/two-factor/verify-totp'
        if (ok) {
          const cadastro = totp && antes && antes.user.twoFactorEnabled !== true
          await auditar(req, cadastro ? 'auth.totp_ativado' : totp ? 'auth.totp_ok' : 'auth.codigo_recuperacao_usado', quem)
        } else {
          await auditar(req, totp ? 'auth.totp_falhou' : 'auth.codigo_recuperacao_falhou', quem, {
            motivo: codigoErro ?? `http_${resposta.status}`,
          })
        }
      } else if (caminho === '/request-password-reset') {
        await auditar(req, 'auth.redefinicao_solicitada', await usuarioPorEmail(db, corpo!.email!))
      } else if (caminho === '/reset-password') {
        await auditar(req, ok ? 'auth.senha_redefinida' : 'auth.redefinicao_falhou', undefined)
      }

      // Resposta ao cliente.
      for (const [nome, valor] of resposta.headers) {
        const n = nome.toLowerCase()
        if (['set-cookie', 'content-length', 'content-encoding', 'transfer-encoding', 'connection', 'x-retry-after'].includes(n)) continue
        reply.header(nome, valor)
      }
      const cookies = resposta.headers.getSetCookie()
      if (cookies.length) reply.header('set-cookie', cookies)

      if (resposta.status === 429) {
        const espera = resposta.headers.get('x-retry-after')
        if (espera) reply.header('Retry-After', espera)
        return reply.code(429).send({ codigo: 'limite_excedido', mensagem: MENSAGEM_LIMITE })
      }
      // O token da sessão só vive no cookie httpOnly: nunca no corpo.
      if (json && 'token' in json) delete json.token
      if (json) return reply.code(resposta.status).header('content-type', 'application/json; charset=utf-8').send(json)
      return reply.code(resposta.status).send(texto || undefined)
    },
  })
}
