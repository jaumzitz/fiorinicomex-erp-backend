// Rotas `/api/interno/*` (docs/07, seção 2). Todas passam pelo guarda de
// sessão do app (negado por padrão): nenhuma é pública.
import type { FastifyInstance } from 'fastify'
import type { Kysely } from 'kysely'
import type { Banco } from '../banco/conexao.js'
import { rotasConfiguracoes } from './configuracoes.js'
import { rotasEmpresas } from './empresas.js'
import { rotasNumerario } from './numerario.js'
import { rotasProcessos } from './processos.js'
import { rotasTributos } from './tributos.js'
import { rotasUsuarios, type ServicoUsuarios } from './usuarios.js'

export async function registrarRotasInternas(app: FastifyInstance, db: Kysely<Banco>, usuarios: ServicoUsuarios) {
  await app.register(
    async (interno) => {
      rotasProcessos(interno, db)
      rotasNumerario(interno, db)
      rotasEmpresas(interno, db)
      rotasTributos(interno, db)
      rotasUsuarios(interno, db, usuarios)
      rotasConfiguracoes(interno, db)
    },
    { prefix: '/api/interno' },
  )
}
