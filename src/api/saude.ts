import type { FastifyInstance } from 'fastify'

/**
 * GET /api/saude: rota pública declarada (exceção ao "tudo exige sessão").
 * Responde só se a API e o banco estão de pé; nada de versão, host ou erro.
 */
export function registrarSaude(app: FastifyInstance, bancoOk: () => Promise<boolean>) {
  app.get('/api/saude', { config: { publica: true } }, async (_req, reply) => {
    const ok = await bancoOk()
    return reply.code(ok ? 200 : 503).send(ok ? { status: 'ok', banco: 'ok' } : { status: 'erro', banco: 'indisponivel' })
  })
}
