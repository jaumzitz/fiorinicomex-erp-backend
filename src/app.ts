import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply } from 'fastify'
import { ErroApi, corpoErro } from './api/erros.js'
import { registrarSaude } from './api/saude.js'

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Exceção declarada ao "toda rota exige sessão". Só para rotas sem dado. */
    publica?: boolean
  }
}

export interface OpcoesApp {
  bancoOk: () => Promise<boolean>
  logLevel?: string
}

const caminhoDe = (url: string) => url.split('?')[0]

export async function criarApp(opcoes: OpcoesApp): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: opcoes.logLevel ?? 'warn',
      serializers: {
        // Sem a query (pode carregar dado pessoal ou token) e sem headers.
        req: (req) => ({ method: req.method, url: caminhoDe(req.url ?? '') }),
      },
    },
    frameworkErrors: (_erro, _req, reply) => {
      void (reply as FastifyReply).code(400).send(corpoErro('requisicao_invalida', 'Requisição inválida.'))
    },
  })

  app.addHook('onRequest', async (req, reply) => {
    reply.headers({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'same-origin',
    })
    // Negado por padrão. A Etapa 2 troca este bloqueio pela verificação da
    // sessão (Better Auth); rota sem `config.publica` nunca fica aberta.
    if (req.routeOptions.config.publica !== true) {
      return reply.code(401).send(corpoErro('nao_autenticado', 'Sessão ausente ou expirada.'))
    }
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

  return app
}
