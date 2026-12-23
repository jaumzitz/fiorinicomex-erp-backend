// Tipos de arquivo aceitos e a conferência pelo CONTEÚDO (docs/06, seção 6).
// O Content-Type e a extensão enviados pelo cliente não valem como prova: o tipo
// sai dos primeiros bytes (e, para planilhas/documentos em ZIP, da lista de
// entradas do arquivo). Só texto puro (CSV e XML) depende também da extensão,
// porque o conteúdo não identifica o formato.
import { open } from 'node:fs/promises'

/**
 * CATÁLOGO FECHADO. A administração escolhe quais destes tipos os anexos aceitam
 * (`configuracao_anexos`), mas nunca acrescenta um: tipo novo = código (um detector
 * em `detectarTipo`, uma entrada em `TIPOS`) + migração do CHECK da tabela.
 * SVG, HTML, executáveis, ZIP genérico e documentos com macro não estão aqui e,
 * portanto, não há configuração que os libere.
 */
export const CHAVES_TIPO = ['pdf', 'png', 'jpeg', 'webp', 'xlsx', 'docx', 'xls', 'csv', 'xml'] as const
export type ChaveTipo = (typeof CHAVES_TIPO)[number]

export interface TipoArquivo {
  chave: ChaveTipo
  /** Nome mostrado ao usuário na administração e no upload. */
  rotulo: string
  mime: string
  /** Extensão canônica (sem ponto). */
  ext: string
  /** Extensões aceitas para o tipo. */
  exts: readonly string[]
  /** Imagem raster validada: pode ser servida inline. */
  imagem: boolean
}

const TIPOS: Record<ChaveTipo, TipoArquivo> = {
  pdf: { chave: 'pdf', rotulo: 'PDF', mime: 'application/pdf', ext: 'pdf', exts: ['pdf'], imagem: false },
  png: { chave: 'png', rotulo: 'Imagem PNG', mime: 'image/png', ext: 'png', exts: ['png'], imagem: true },
  jpeg: { chave: 'jpeg', rotulo: 'Imagem JPEG', mime: 'image/jpeg', ext: 'jpg', exts: ['jpg', 'jpeg'], imagem: true },
  webp: { chave: 'webp', rotulo: 'Imagem WebP', mime: 'image/webp', ext: 'webp', exts: ['webp'], imagem: true },
  xlsx: {
    chave: 'xlsx', rotulo: 'Planilha Excel (.xlsx)',
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ext: 'xlsx',
    exts: ['xlsx'],
    imagem: false,
  },
  docx: {
    chave: 'docx', rotulo: 'Documento Word (.docx)',
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ext: 'docx',
    exts: ['docx'],
    imagem: false,
  },
  xls: { chave: 'xls', rotulo: 'Planilha Excel antiga (.xls)', mime: 'application/vnd.ms-excel', ext: 'xls', exts: ['xls'], imagem: false },
  csv: { chave: 'csv', rotulo: 'Planilha CSV', mime: 'text/csv', ext: 'csv', exts: ['csv'], imagem: false },
  xml: { chave: 'xml', rotulo: 'Arquivo XML', mime: 'application/xml', ext: 'xml', exts: ['xml'], imagem: false },
}

/** Padrão de fábrica da configuração de anexos (todo o catálogo). Logo e ícone usam só `TIPOS_IMAGEM`. */
export const TIPOS_ANEXO_PADRAO: readonly ChaveTipo[] = CHAVES_TIPO

/** Entrada do catálogo (a chave vem do código ou foi validada contra `CHAVES_TIPO`). */
export const tipoDaChave = (chave: ChaveTipo): TipoArquivo => TIPOS[chave]

/** Chaves que pertencem ao catálogo, na ordem do catálogo (descarta o que não é dele). */
export const apenasDoCatalogo = (chaves: readonly string[]): ChaveTipo[] =>
  CHAVES_TIPO.filter((c) => chaves.includes(c))
export const TIPOS_IMAGEM: readonly ChaveTipo[] = ['png', 'jpeg', 'webp']

export const tipoPorMime = (mime: string | null | undefined): TipoArquivo | undefined =>
  Object.values(TIPOS).find((t) => t.mime === mime)

const TAMANHO_CABECALHO = 64 * 1024
const LIMITE_DIRETORIO_ZIP = 4 * 1024 * 1024

export function extensaoDe(nome: string): string {
  const i = nome.lastIndexOf('.')
  return i <= 0 ? '' : nome.slice(i + 1).toLowerCase()
}

/** Garante que o nome termine com uma extensão coerente com o tipo detectado. */
export function ajustarExtensao(nome: string, tipo: TipoArquivo): string {
  return tipo.exts.includes(extensaoDe(nome)) ? nome : `${nome}.${tipo.ext}`
}

const assinatura = (b: Buffer, bytes: number[], deslocamento = 0) =>
  b.length >= deslocamento + bytes.length && bytes.every((v, i) => b[deslocamento + i] === v)

/** Texto simples (CSV, XML): sem NUL nem controle, aceita UTF-8 e Windows-1252. */
function pareceTexto(b: Buffer): boolean {
  for (const v of b) {
    if (v === 0x09 || v === 0x0a || v === 0x0d) continue
    if (v < 0x20) return false
  }
  return true
}

/** Conteúdo ativo disfarçado de texto (HTML, SVG, script): nunca como CSV/XML. */
const CONTEUDO_ATIVO = /<\s*(svg|html|script|iframe|object|embed)[\s>/]|<!doctype\s+html/i

function semBom(b: Buffer): Buffer {
  return b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? b.subarray(3) : b
}

/** Entradas do ZIP pelo diretório central (sem descompactar nada). */
async function entradasZip(fh: Awaited<ReturnType<typeof open>>, tamanho: number): Promise<Set<string> | null> {
  const cauda = Buffer.alloc(Math.min(tamanho, 22 + 65535))
  await fh.read(cauda, 0, cauda.length, tamanho - cauda.length)
  let fim = -1
  for (let i = cauda.length - 22; i >= 0; i--) {
    if (cauda.readUInt32LE(i) === 0x06054b50) {
      fim = i
      break
    }
  }
  if (fim < 0) return null
  const total = cauda.readUInt16LE(fim + 10)
  const tamDir = cauda.readUInt32LE(fim + 12)
  const posDir = cauda.readUInt32LE(fim + 16)
  // ZIP64 não existe em planilhas e documentos de escritório.
  if (tamDir === 0xffffffff || posDir === 0xffffffff || tamDir > LIMITE_DIRETORIO_ZIP) return null
  if (posDir + tamDir > tamanho) return null
  const dir = Buffer.alloc(tamDir)
  await fh.read(dir, 0, tamDir, posDir)
  const nomes = new Set<string>()
  let p = 0
  for (let n = 0; n < total && p + 46 <= dir.length; n++) {
    if (dir.readUInt32LE(p) !== 0x02014b50) return null
    const nome = dir.readUInt16LE(p + 28)
    const extra = dir.readUInt16LE(p + 30)
    const comentario = dir.readUInt16LE(p + 32)
    if (p + 46 + nome > dir.length) return null
    nomes.add(dir.subarray(p + 46, p + 46 + nome).toString('utf8'))
    p += 46 + nome + extra + comentario
  }
  return nomes
}

/**
 * Descobre o tipo pelo conteúdo do arquivo em disco, entre os `permitidos`.
 * `nome` é o nome já sanitizado (só serve para CSV, XML e `.xls`).
 * Devolve `null` se o conteúdo não for de nenhum tipo permitido.
 */
export async function detectarTipo(
  caminho: string,
  nome: string,
  permitidos: readonly ChaveTipo[],
): Promise<TipoArquivo | null> {
  const fh = await open(caminho, 'r')
  try {
    const { size } = await fh.stat()
    if (size === 0) return null
    const cab = Buffer.alloc(Math.min(size, TAMANHO_CABECALHO))
    await fh.read(cab, 0, cab.length, 0)

    const escolher = (chave: ChaveTipo) => (permitidos.includes(chave) ? TIPOS[chave] : null)
    const ext = extensaoDe(nome)

    if (assinatura(cab, [0x25, 0x50, 0x44, 0x46, 0x2d])) return escolher('pdf')
    if (assinatura(cab, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return escolher('png')
    if (assinatura(cab, [0xff, 0xd8, 0xff])) return escolher('jpeg')
    if (assinatura(cab, [0x52, 0x49, 0x46, 0x46]) && assinatura(cab, [0x57, 0x45, 0x42, 0x50], 8)) {
      return escolher('webp')
    }
    if (assinatura(cab, [0x50, 0x4b, 0x03, 0x04])) {
      const nomes = await entradasZip(fh, size)
      if (!nomes?.has('[Content_Types].xml')) return null
      // Com macro (vbaProject.bin) não: documentos com código não entram.
      if (nomes.has('xl/workbook.xml') && !nomes.has('xl/vbaProject.bin')) return escolher('xlsx')
      if (nomes.has('word/document.xml') && !nomes.has('word/vbaProject.bin')) return escolher('docx')
      return null
    }
    // Planilha antiga (OLE2): o conteúdo não distingue .xls de .doc; só aceita com a extensão .xls.
    if (assinatura(cab, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
      return ext === 'xls' ? escolher('xls') : null
    }

    // Texto: o conteúdo só prova que é texto; o formato vem da extensão.
    if (ext === 'csv' || ext === 'xml') {
      const texto = semBom(cab)
      if (!pareceTexto(texto) || CONTEUDO_ATIVO.test(texto.toString('latin1'))) return null
      if (ext === 'xml' && texto.toString('latin1').trimStart()[0] !== '<') return null
      return escolher(ext)
    }
    return null
  } finally {
    await fh.close()
  }
}

// ---------- Dimensões de imagem (logo e ícone) ----------

export interface Dimensoes {
  largura: number
  altura: number
}

/** Lê largura e altura do cabeçalho; `null` se o arquivo estiver malformado. */
export function dimensoesDe(b: Buffer, chave: ChaveTipo): Dimensoes | null {
  try {
    if (chave === 'png') {
      if (b.toString('latin1', 12, 16) !== 'IHDR') return null
      return { largura: b.readUInt32BE(16), altura: b.readUInt32BE(20) }
    }
    if (chave === 'webp') {
      const bloco = b.toString('latin1', 12, 16)
      if (bloco === 'VP8 ') return { largura: b.readUInt16LE(26) & 0x3fff, altura: b.readUInt16LE(28) & 0x3fff }
      if (bloco === 'VP8L') {
        if (b[20] !== 0x2f) return null
        const bits = b.readUInt32LE(21)
        return { largura: (bits & 0x3fff) + 1, altura: ((bits >> 14) & 0x3fff) + 1 }
      }
      if (bloco === 'VP8X') return { largura: b.readUIntLE(24, 3) + 1, altura: b.readUIntLE(27, 3) + 1 }
      return null
    }
    if (chave === 'jpeg') {
      let i = 2
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) return null
        const marcador = b[i + 1]!
        if (marcador === 0xff) {
          i++
          continue
        }
        // SOF0..SOF15, menos DHT (C4), JPG (C8) e DAC (CC).
        if (marcador >= 0xc0 && marcador <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marcador)) {
          return { largura: b.readUInt16BE(i + 7), altura: b.readUInt16BE(i + 5) }
        }
        i += 2 + b.readUInt16BE(i + 2)
      }
      return null
    }
  } catch {
    return null
  }
  return null
}
