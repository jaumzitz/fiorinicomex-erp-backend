// Logo horizontal e ícone da empresa (docs/07, seção 2.6). Só PNG, JPEG e WebP
// (SVG pode carregar script e fica de fora), com tamanho e dimensões limitados.
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { FastifyInstance } from 'fastify'
import type { Kysely } from 'kysely'
import type { Armazenamento } from '../armazenamento/disco.js'
import { TIPOS_IMAGEM, dimensoesDe } from '../armazenamento/tipos.js'
import type { Banco } from '../banco/conexao.js'
import { enviarArquivo, receberUpload } from './arquivos.js'
import { atorDe, auditar } from './auditoria.js'
import { carregarEmpresaConfig } from './configuracoes.js'
import { invalido, naoEncontrado } from './erros.js'
import { semCorpo } from './validacao.js'

const LIMITE_IMAGEM_BYTES = 2 * 1024 * 1024

const IMAGENS = {
  logo: { nome: 'logo', maximoPx: 4096 },
  icone: { nome: 'icone', maximoPx: 1024 },
} as const

type Tipo = keyof typeof IMAGENS

/** Tipo da rota; qualquer outro valor é 404 (a rota não existe). */
function tipoDaRota(valor: string): Tipo {
  if (valor !== 'logo' && valor !== 'icone') throw naoEncontrado()
  return valor
}

const colunas = (tipo: Tipo, caminho: string | null, mime: string | null) =>
  tipo === 'logo'
    ? { logoHorizontalCaminho: caminho, logoHorizontalTipoMime: mime }
    : { iconeCaminho: caminho, iconeTipoMime: mime }

export function rotasImagensEmpresa(app: FastifyInstance, db: Kysely<Banco>, armazenamento: Armazenamento): void {
  const lerAtual = (trx: Kysely<Banco>, tipo: Tipo) =>
    trx
      .selectFrom('empresaConfig')
      .select(['id', 'logoHorizontalCaminho', 'logoHorizontalTipoMime', 'iconeCaminho', 'iconeTipoMime'])
      .forUpdate()
      .executeTakeFirstOrThrow()
      .then((l) =>
        tipo === 'logo'
          ? { id: l.id, caminho: l.logoHorizontalCaminho, mime: l.logoHorizontalTipoMime }
          : { id: l.id, caminho: l.iconeCaminho, mime: l.iconeTipoMime },
      )

  app.post<{ Params: { tipo: string } }>('/empresa-config/imagens/:tipo', async (req, reply) => {
    const tipo = tipoDaRota(req.params.tipo)
    const ator = atorDe(req)
    const recebido = await receberUpload(req, armazenamento, { maximo: LIMITE_IMAGEM_BYTES, permitidos: TIPOS_IMAGEM })
    const caminho = `empresa/${IMAGENS[tipo].nome}-${randomUUID()}`
    try {
      // Cabeçalho da imagem (no máximo 2 MB em memória): dimensões plausíveis.
      const medidas = dimensoesDe(await readFile(recebido.temporario), recebido.tipo.chave)
      const limite = IMAGENS[tipo].maximoPx
      if (!medidas || medidas.largura < 1 || medidas.altura < 1) throw invalido('arquivo', 'imagem_invalida')
      if (medidas.largura > limite || medidas.altura > limite) throw invalido('arquivo', 'acima_do_maximo')

      const anterior = await db.transaction().execute(async (trx) => {
        const atual = await lerAtual(trx, tipo)
        await trx
          .updateTable('empresaConfig')
          .set(colunas(tipo, caminho, recebido.tipo.mime))
          .where('id', '=', atual.id)
          .execute()
        await auditar(trx, ator, {
          acao: 'empresa_config.imagem_alterada',
          entidade: 'empresa_config',
          entidadeId: atual.id,
          depois: { imagem: tipo, tipoMime: recebido.tipo.mime, tamanhoBytes: recebido.tamanho },
        })
        await armazenamento.promover(recebido.temporario, caminho)
        return atual.caminho
      })
      if (anterior) await armazenamento.remover(anterior).catch(() => req.log.error('falha ao apagar imagem antiga'))
      return reply.code(200).send(await carregarEmpresaConfig(db))
    } catch (erro) {
      await armazenamento.descartar(recebido.temporario).catch(() => undefined)
      await armazenamento.remover(caminho).catch(() => undefined)
      throw erro
    }
  })

  app.delete<{ Params: { tipo: string } }>('/empresa-config/imagens/:tipo', async (req) => {
    semCorpo(req.body)
    const tipo = tipoDaRota(req.params.tipo)
    const ator = atorDe(req)
    const anterior = await db.transaction().execute(async (trx) => {
      const atual = await lerAtual(trx, tipo)
      if (atual.caminho) {
        await trx.updateTable('empresaConfig').set(colunas(tipo, null, null)).where('id', '=', atual.id).execute()
        await auditar(trx, ator, {
          acao: 'empresa_config.imagem_removida',
          entidade: 'empresa_config',
          entidadeId: atual.id,
          antes: { imagem: tipo },
        })
      }
      return atual.caminho
    })
    if (anterior) await armazenamento.remover(anterior).catch(() => req.log.error('falha ao apagar imagem removida'))
    return carregarEmpresaConfig(db)
  })
}

const REGEX_VERSAO = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * Leitura PÚBLICA (sem sessão) do logo e do ícone, para a tela de login:
 * `GET /api/publico/identidade/{logo|icone}`. É a única exceção declarada ao "toda
 * rota exige sessão" que serve arquivo. Só estes dois arquivos, nunca outro dado da
 * empresa; `404` se a imagem não existir. Fica fora de `/interno` de propósito: o
 * prefixo `/interno` continua significando "exige sessão", sem exceções.
 * Cache: com `?v=` igual à versão atual, imutável por um ano (a URL muda a cada
 * upload); sem `v` ou com `v` velho, o navegador revalida com o ETag.
 */
export function rotasIdentidadePublica(app: FastifyInstance, db: Kysely<Banco>, armazenamento: Armazenamento): void {
  app.get<{ Params: { tipo: string }; Querystring: { v?: unknown } }>(
    '/identidade/:tipo',
    { config: { publica: true } },
    async (req, reply) => {
      const tipo = tipoDaRota(req.params.tipo)
      const l = await db
        .selectFrom('empresaConfig')
        .select(['logoHorizontalCaminho', 'logoHorizontalTipoMime', 'iconeCaminho', 'iconeTipoMime'])
        .executeTakeFirstOrThrow()
      const caminho = tipo === 'logo' ? l.logoHorizontalCaminho : l.iconeCaminho
      const mime = tipo === 'logo' ? l.logoHorizontalTipoMime : l.iconeTipoMime
      if (!caminho) throw naoEncontrado()
      const versao = caminho.slice(-36)
      const etag = `"${versao}"`
      const pedida = typeof req.query.v === 'string' && REGEX_VERSAO.test(req.query.v) ? req.query.v : undefined
      const cache = pedida === versao ? 'public, max-age=31536000, immutable' : 'public, no-cache'
      if (req.headers['if-none-match'] === etag) {
        return reply.code(304).header('ETag', etag).header('Cache-Control', cache).send()
      }
      return enviarArquivo(reply, armazenamento, { caminho, mime, nome: IMAGENS[tipo].nome, cache, etag })
    },
  )
}
