// Rotas `/api/interno/*` (docs/07, seção 2). Todas passam pelo guarda de
// sessão do app (negado por padrão): nenhuma é pública. A única exceção do app
// que serve arquivo fica em `/api/publico/identidade/*` (logo e ícone).
import multipart from '@fastify/multipart'
import type { FastifyInstance } from 'fastify'
import type { Kysely } from 'kysely'
import type { Armazenamento } from '../armazenamento/disco.js'
import type { Banco } from '../banco/conexao.js'
import { rotasAnexos } from './anexos.js'
import { rotasAuditoriaProcesso } from './auditoria-processo.js'
import { LIMITE_ANEXO_BYTES } from './arquivos.js'
import { rotasConfiguracaoAnexos } from './configuracao-anexos.js'
import { rotasConfiguracoes } from './configuracoes.js'
import { rotasEmpresas } from './empresas.js'
import { rotasIdentidadePublica, rotasImagensEmpresa } from './imagens-empresa.js'
import { rotasNumerario } from './numerario.js'
import { rotasProcessos } from './processos.js'
import { rotasTributos } from './tributos.js'
import { rotasUsuarios, type ServicoUsuarios } from './usuarios.js'

export async function registrarRotasInternas(
  app: FastifyInstance,
  db: Kysely<Banco>,
  usuarios: ServicoUsuarios,
  armazenamento: Armazenamento,
) {
  await app.register(
    async (interno) => {
      rotasProcessos(interno, db)
      rotasNumerario(interno, db)
      rotasAuditoriaProcesso(interno, db)
      rotasEmpresas(interno, db)
      rotasTributos(interno, db)
      rotasUsuarios(interno, db, usuarios)
      rotasConfiguracoes(interno, db)
      rotasConfiguracaoAnexos(interno, db)
      // Multipart só neste escopo: as demais rotas continuam recusando esse tipo de corpo.
      await interno.register(async (arquivos) => {
        await arquivos.register(multipart, {
          limits: { fileSize: LIMITE_ANEXO_BYTES, files: 1, fields: 0, parts: 2, headerPairs: 20, fieldNameSize: 100 },
        })
        rotasAnexos(arquivos, db, armazenamento)
        rotasImagensEmpresa(arquivos, db, armazenamento)
      })
    },
    { prefix: '/api/interno' },
  )
  await app.register(async (publico) => rotasIdentidadePublica(publico, db, armazenamento), { prefix: '/api/publico' })
}
