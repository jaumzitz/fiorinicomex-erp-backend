// Tipos de anexo aceitos e tamanho máximo, configuráveis pela administração
// (docs/07, seção 2.9). A lista é sempre um SUBCONJUNTO do catálogo fechado do
// código (`CHAVES_TIPO`): a configuração não cria tipo, não desliga a validação
// pelo conteúdo e não passa do teto de 25 MB. Lida do banco a cada upload: a
// mudança vale na requisição seguinte.
import type { FastifyInstance } from 'fastify'
import type { Kysely } from 'kysely'
import { z } from 'zod'
import { CHAVES_TIPO, apenasDoCatalogo, tipoDaChave, type ChaveTipo } from '../armazenamento/tipos.js'
import type { Banco } from '../banco/conexao.js'
import type { ConfiguracaoAnexos, TipoAnexoCatalogo, TiposAnexoAceitos } from '../dominio.js'
import { atorDe, auditar, type Ator } from './auditoria.js'
import { LIMITE_ANEXO_MB } from './arquivos.js'
import { proibido } from './erros.js'
import { semCorpo, validar } from './validacao.js'

export interface RegrasAnexo {
  tipos: ChaveTipo[]
  maximoBytes: number
}

const PADRAO = { tiposPermitidos: [...CHAVES_TIPO] as ChaveTipo[], tamanhoMaximoMb: LIMITE_ANEXO_MB }

const descrever = (chave: ChaveTipo): TipoAnexoCatalogo => {
  const t = tipoDaChave(chave)
  return { chave: t.chave, rotulo: t.rotulo, extensoes: [...t.exts], mime: t.mime }
}

/** Regras vigentes para o upload (sempre filtradas pelo catálogo e limitadas ao teto). */
export async function lerRegrasAnexo(db: Kysely<Banco>): Promise<RegrasAnexo> {
  const c = await db.selectFrom('configuracaoAnexos').selectAll().executeTakeFirstOrThrow()
  return {
    tipos: apenasDoCatalogo(c.tiposPermitidos),
    maximoBytes: Math.min(c.tamanhoMaximoMb, LIMITE_ANEXO_MB) * 1024 * 1024,
  }
}

async function carregar(db: Kysely<Banco>): Promise<ConfiguracaoAnexos> {
  const c = await db.selectFrom('configuracaoAnexos').selectAll().executeTakeFirstOrThrow()
  return {
    tiposPermitidos: apenasDoCatalogo(c.tiposPermitidos),
    tamanhoMaximoMb: c.tamanhoMaximoMb,
    tetoMb: LIMITE_ANEXO_MB,
    catalogo: CHAVES_TIPO.map(descrever),
    // Só depois da primeira alteração por um usuário (antes, é a linha padrão).
    ...(c.atualizadoPor ? { atualizadoEm: c.atualizadoEm.toISOString(), atualizadoPor: c.atualizadoPor } : {}),
  }
}

const esquema = z.strictObject({
  tiposPermitidos: z
    .array(z.enum(CHAVES_TIPO))
    .min(1)
    .max(CHAVES_TIPO.length)
    .refine((chaves) => new Set(chaves).size === chaves.length),
  tamanhoMaximoMb: z.number().int().min(1).max(LIMITE_ANEXO_MB),
})

/** Só `admin` muda o que o sistema aceita receber (o desenvolvedor não: docs/07, seção 2.9). */
function exigirAdmin(ator: Ator) {
  if (ator.papel !== 'admin') throw proibido()
}

export function rotasConfiguracaoAnexos(app: FastifyInstance, db: Kysely<Banco>): void {
  // Para o front mostrar no upload: qualquer usuário com sessão.
  app.get('/anexos/tipos-aceitos', async (): Promise<TiposAnexoAceitos> => {
    const r = await lerRegrasAnexo(db)
    return {
      tipos: r.tipos.map(descrever),
      tamanhoMaximoMb: r.maximoBytes / (1024 * 1024),
      tamanhoMaximoBytes: r.maximoBytes,
    }
  })

  app.get('/configuracao-anexos', (req) => {
    exigirAdmin(atorDe(req))
    return carregar(db)
  })

  async function gravar(ator: Ator, dados: { tiposPermitidos: ChaveTipo[]; tamanhoMaximoMb: number }) {
    const novos = apenasDoCatalogo(dados.tiposPermitidos)
    return db.transaction().execute(async (trx) => {
      const atual = await trx.selectFrom('configuracaoAnexos').selectAll().forUpdate().executeTakeFirstOrThrow()
      const antes = { tiposPermitidos: apenasDoCatalogo(atual.tiposPermitidos), tamanhoMaximoMb: atual.tamanhoMaximoMb }
      const tiposMudaram = antes.tiposPermitidos.join(',') !== novos.join(',')
      const tamanhoMudou = antes.tamanhoMaximoMb !== dados.tamanhoMaximoMb
      if (tiposMudaram || tamanhoMudou) {
        await trx
          .updateTable('configuracaoAnexos')
          .set({ tiposPermitidos: novos, tamanhoMaximoMb: dados.tamanhoMaximoMb, atualizadoPor: ator.id })
          .execute()
        // Só as chaves do catálogo e o tamanho: nada de dado pessoal nem de arquivo.
        await auditar(trx, ator, {
          acao: 'configuracao_anexos.atualizada',
          entidade: 'configuracao_anexos',
          antes,
          depois: { tiposPermitidos: novos, tamanhoMaximoMb: dados.tamanhoMaximoMb },
        })
      }
      return carregar(trx)
    })
  }

  app.put('/configuracao-anexos', (req) => {
    const ator = atorDe(req)
    exigirAdmin(ator)
    return gravar(ator, validar(esquema, req.body))
  })

  app.post('/configuracao-anexos/restaurar-padrao', (req) => {
    const ator = atorDe(req)
    exigirAdmin(ator)
    semCorpo(req.body)
    return gravar(ator, PADRAO)
  })
}
