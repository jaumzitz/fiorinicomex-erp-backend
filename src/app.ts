import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply } from 'fastify'
import { ErroApi, corpoErro } from './api/erros.js'
import { Armazenamento } from './armazenamento/disco.js'
import type { Kysely } from 'kysely'
import { registrarEu } from './api/eu.js'
import { registrarRotasInternas } from './api/interno.js'
import { registrarSaude } from './api/saude.js'
import type { Auth, UsuarioSessao } from './auth/auth.js'
import type { EnviarEmail } from './auth/email.js'
import { registrarRotasAuth, cabecalhosDe } from './auth/rotas.js'
import { resolverSessao } from './auth/sessao.js'
import type { TentativasLogin } from './auth/tentativas.js'
import type { Banco } from './banco/conexao.js'

declare module 'fastify' {
  interface FastifyRequest {
    /** Preenchido pelo guarda de sessão em toda rota que não é pública. */
    usuario?: UsuarioSessao
  }

  interface FastifyContextConfig {
    /** Exceção declarada ao "toda rota exige sessão". Só para rotas sem dado. */
    publica?: boolean
  }
}

export interface OpcoesApp {
  bancoOk: () => Promise<boolean>
  logLevel?: string
  /** Sem isto nenhuma rota protegida abre (negado por padrão). */
  auth?: {
    db: Kysely<Banco>
    auth: Auth
    urlPublica: string
    /** Transporte do e-mail de convite (arquivo em dev, descartado até haver SMTP). */
    enviarEmail: EnviarEmail
    /** Raiz dos anexos, logo e ícone (fora do repositório e de pasta servida). */
    armazenamentoDir: string
    origensPermitidas: string[]
    trustProxy?: boolean
    tentativas?: TentativasLogin
  }
}

const METODOS_SEGUROS = new Set(['GET', 'HEAD', 'OPTIONS'])

const caminhoDe = (url: string) => url.split('?')[0] ?? ''

/**
 * Erro no log sem dado de usuário. O serializador padrão copia `message` e todas as
 * propriedades do erro; no `pg` isso inclui `detail` ("Key (email)=(x@y) already
 * exists") e `where`. Aqui vão só o tipo, o código, o nome da restrição e da tabela e
 * os quadros da pilha (sem a primeira linha, que repete a mensagem).
 */
export function serializarErro(erro: unknown): { type: string; message: string; stack: string; [chave: string]: unknown } {
  const base = { message: '[omitida]', stack: '' }
  if (!erro || typeof erro !== 'object') return { ...base, type: typeof erro }
  const e = erro as { name?: unknown; code?: unknown; constraint?: unknown; table?: unknown; stack?: unknown }
  const texto = (v: unknown) => (typeof v === 'string' ? v.slice(0, 100) : undefined)
  const pilha = typeof e.stack === 'string' ? e.stack.split('\n').slice(1, 8).map((l) => l.trim()).join('\n') : ''
  return {
    type: texto(e.name) ?? 'Error',
    message: '[omitida]',
    stack: pilha,
    codigo: texto(e.code),
    restricao: texto(e.constraint),
    tabela: texto(e.table),
  }
}

export async function criarApp(opcoes: OpcoesApp): Promise<FastifyInstance> {
  const app = Fastify({
    trustProxy: opcoes.auth?.trustProxy ?? false,
    bodyLimit: 64 * 1024,
    logger: {
      level: opcoes.logLevel ?? 'warn',
      serializers: {
        // Sem a query (pode carregar dado pessoal ou token) e sem headers.
        req: (req) => ({ method: req.method, url: caminhoDe(req.url ?? '').replace(/(\/reset-password\/)[^/]+/, '$1[token]') }),
        err: serializarErro,
      },
    },
    frameworkErrors: (_erro, _req, reply) => {
      void (reply as FastifyReply).code(400).send(corpoErro('requisicao_invalida', 'Requisição inválida.'))
    },
  })

  const origens = new Set(opcoes.auth ? [opcoes.auth.urlPublica, ...opcoes.auth.origensPermitidas] : [])

  app.addHook('onRequest', async (req, reply) => {
    reply.headers({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'same-origin',
    })
    // Escritas só de origem conhecida (CSRF, docs/06 seção 2.3). Sem Origin, recusa.
    if (!METODOS_SEGUROS.has(req.method) && !origens.has(String(req.headers.origin ?? ''))) {
      return reply.code(403).send(corpoErro('origem_invalida', 'Origem não permitida.'))
    }
    // Negado por padrão: rota sem `config.publica` exige sessão plena.
    if (req.routeOptions.config.publica === true) return
    const servico = opcoes.auth
    const resultado = servico
      ? await resolverSessao(servico.auth, servico.db, cabecalhosDe(req))
      : ({ tipo: 'nao_autenticado' } as const)
    if (resultado.tipo === 'totp_pendente') {
      return reply.code(403).send(corpoErro('totp_pendente', 'Verificação em duas etapas pendente.'))
    }
    if (resultado.tipo !== 'ok') {
      return reply.code(401).send(corpoErro('nao_autenticado', 'Sessão ausente ou expirada.'))
    }
    req.usuario = resultado.usuario
  })

  app.setErrorHandler((falha: FastifyError | ErroApi, req, reply) => {
    if (falha instanceof ErroApi) {
      req.log.warn({ req, codigo: falha.codigo, status: falha.statusCode }, 'requisição recusada')
      return reply.code(falha.statusCode).send(falha.corpo())
    }
    const status = falha.statusCode && falha.statusCode >= 400 && falha.statusCode < 500 ? falha.statusCode : 500
    if (status === 500) {
      req.log.error({ req, err: falha }, 'erro na requisição')
      return reply.code(500).send(corpoErro('erro_interno', 'Erro interno.'))
    }
    // A mensagem de um 4xx pode repetir o que foi enviado: não vai para o log.
    req.log.warn({ req, codigo: falha.code, status }, 'requisição recusada')
    return reply
      .code(status)
      .send(corpoErro(status === 413 ? 'muito_grande' : 'requisicao_invalida', 'Requisição inválida.'))
  })

  app.setNotFoundHandler((_req, reply) => reply.code(404).send(corpoErro('nao_encontrado', 'Recurso não encontrado.')))

  registrarSaude(app, opcoes.bancoOk)
  if (opcoes.auth) {
    const { db, auth, urlPublica, tentativas, enviarEmail, armazenamentoDir } = opcoes.auth
    const armazenamento = new Armazenamento(armazenamentoDir)
    await armazenamento.iniciar()
    registrarRotasAuth(app, { db, auth, urlPublica, tentativas })
    registrarEu(app, db)
    await registrarRotasInternas(app, db, { auth, enviarEmail, urlPublica }, armazenamento)
  }

  return app
}
