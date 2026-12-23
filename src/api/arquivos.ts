// Recebimento (multipart em streaming) e envio de arquivos, comuns a anexos e
// às imagens da empresa. Nada do que o cliente manda decide caminho em disco,
// tipo ou cabeçalho de resposta.
import type { FastifyReply, FastifyRequest } from 'fastify'
import { ArquivoGrandeDemais, type Armazenamento } from '../armazenamento/disco.js'
import { cabecalhoDisposicao, sanitizarNome } from '../armazenamento/nomes.js'
import { detectarTipo, tipoPorMime, type ChaveTipo, type TipoArquivo } from '../armazenamento/tipos.js'
import { ErroApi, invalido, naoEncontrado } from './erros.js'

/** TETO rígido de anexo de PI (docs/06, seção 6); a administração só pode baixar o limite. */
export const LIMITE_ANEXO_MB = 25
export const LIMITE_ANEXO_BYTES = LIMITE_ANEXO_MB * 1024 * 1024
/** Margem sobre o limite do arquivo para o envelope multipart (cabeçalhos das partes). */
export const MARGEM_MULTIPART_BYTES = 64 * 1024

export interface ArquivoRecebido {
  /** Arquivo temporário na pasta do armazenamento: promover ou descartar. */
  temporario: string
  tamanho: number
  tipo: TipoArquivo
  /** Nome enviado, só sanitizado (metadado). */
  nomeOriginal: string
}

const CODIGOS_DE_LIMITE = new Set(['FST_PARTS_LIMIT', 'FST_FILES_LIMIT', 'FST_FIELDS_LIMIT'])

/** Erros do multipart viram respostas do contrato; o resto sobe como está. */
function traduzir(erro: unknown): unknown {
  if (erro instanceof ArquivoGrandeDemais) return invalido('arquivo', 'acima_do_maximo')
  const codigo = (erro as { code?: string } | null)?.code
  if (codigo === 'FST_REQ_FILE_TOO_LARGE') return invalido('arquivo', 'acima_do_maximo')
  if (codigo && CODIGOS_DE_LIMITE.has(codigo)) return invalido('arquivo', 'campo_nao_permitido')
  if (codigo === 'FST_INVALID_MULTIPART_CONTENT_TYPE') {
    return new ErroApi(415, 'tipo_conteudo_invalido', 'Envie multipart/form-data.')
  }
  return erro
}

/**
 * Lê o corpo multipart sem carregá-lo na memória: exatamente um arquivo no campo
 * `arquivo` (qualquer outro campo ou arquivo é 422). O tipo sai do conteúdo.
 */
export async function receberUpload(
  req: FastifyRequest,
  armazenamento: Armazenamento,
  opcoes: { maximo: number; permitidos: readonly ChaveTipo[] },
): Promise<ArquivoRecebido> {
  if (!req.isMultipart()) throw new ErroApi(415, 'tipo_conteudo_invalido', 'Envie multipart/form-data.')
  let temporario: string | undefined
  try {
    let tamanho = 0
    let nomeEnviado = ''
    let recebeu = false
    for await (const parte of req.parts({ limits: { fileSize: opcoes.maximo, files: 1, fields: 0, parts: 2 } })) {
      if (parte.type !== 'file' || parte.fieldname !== 'arquivo' || recebeu) {
        if (parte.type === 'file') parte.file.resume()
        throw invalido('arquivo', 'campo_nao_permitido')
      }
      recebeu = true
      nomeEnviado = parte.filename
      const gravado = await armazenamento.receber(parte.file, opcoes.maximo)
      temporario = gravado.caminho
      tamanho = gravado.tamanho
    }
    if (!temporario) throw invalido('arquivo', 'obrigatorio')
    if (tamanho === 0) throw invalido('arquivo', 'arquivo_vazio')
    const nomeOriginal = sanitizarNome(nomeEnviado)
    const tipo = await detectarTipo(temporario, nomeOriginal, opcoes.permitidos)
    if (!tipo) throw invalido('arquivo', 'tipo_nao_permitido')
    return { temporario, tamanho, tipo, nomeOriginal }
  } catch (erro) {
    if (temporario) await armazenamento.descartar(temporario).catch(() => undefined)
    throw traduzir(erro)
  }
}

/**
 * Responde com os bytes do arquivo. Imagem validada vai inline; todo o resto é
 * `attachment`. `nosniff` e uma CSP restritiva vão em toda resposta de arquivo:
 * mesmo que algo ativo passasse pela validação, o navegador não o executa.
 */
export async function enviarArquivo(
  reply: FastifyReply,
  armazenamento: Armazenamento,
  arquivo: { caminho: string; mime: string | null; nome: string; cache?: string; etag?: string },
): Promise<FastifyReply> {
  const tipo = tipoPorMime(arquivo.mime)
  const aberto = await armazenamento.abrir(arquivo.caminho)
  if (!aberto) {
    // Linha sem arquivo no disco: inconsistência a investigar (o caminho não vai no log).
    reply.log.error('arquivo ausente no armazenamento')
    throw naoEncontrado()
  }
  reply
    .header('Content-Type', tipo?.mime ?? 'application/octet-stream')
    .header('Content-Length', aberto.tamanho)
    .header('Content-Disposition', cabecalhoDisposicao(tipo?.imagem ? 'inline' : 'attachment', arquivo.nome))
    .header('X-Content-Type-Options', 'nosniff')
    .header('Content-Security-Policy', "default-src 'none'; sandbox")
  // Sem `cache`, vale o `no-store` global (anexos e demais arquivos nunca ficam em cache).
  if (arquivo.cache) reply.header('Cache-Control', arquivo.cache)
  if (arquivo.etag) reply.header('ETag', arquivo.etag)
  return reply.send(aberto.fluxo)
}
