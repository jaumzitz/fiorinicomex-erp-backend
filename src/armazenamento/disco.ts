// Armazenamento em disco, fora do repositório e de qualquer pasta servida.
//
// Layout sob a raiz:
//   tmp/{uuid}.part                  upload em andamento (mesmo volume: rename atômico)
//   {processo_id}/{anexo_id}         anexos (UUIDs do servidor)
//   empresa/{logo|icone}-{uuid}      imagens da empresa
//
// Todo caminho é montado só a partir de UUIDs e passa por `resolver`, que
// recusa o que não casa com esse formato ou escapa da raiz (path traversal).
import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, type ReadStream } from 'node:fs'
import { mkdir, open, readdir, rename, stat, unlink } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const CAMINHO_VALIDO = new RegExp(`^(${UUID}/${UUID}|empresa/(logo|icone)-${UUID})$`)

export class ArquivoGrandeDemais extends Error {
  constructor() {
    super('Arquivo acima do limite.')
  }
}

export interface ArquivoTemporario {
  caminho: string
  tamanho: number
}

const ausente = (e: unknown) => (e as NodeJS.ErrnoException | null)?.code === 'ENOENT'

export class Armazenamento {
  readonly raiz: string

  constructor(raiz: string) {
    this.raiz = resolve(raiz)
  }

  private get pastaTemporaria() {
    return join(this.raiz, 'tmp')
  }

  /** Cria as pastas e apaga sobras de uploads interrompidos (mais de 1 hora). */
  async iniciar(): Promise<void> {
    await mkdir(this.pastaTemporaria, { recursive: true, mode: 0o700 })
    const limite = Date.now() - 60 * 60 * 1000
    for (const nome of await readdir(this.pastaTemporaria)) {
      if (!nome.endsWith('.part')) continue
      const caminho = join(this.pastaTemporaria, nome)
      try {
        if ((await stat(caminho)).mtimeMs < limite) await unlink(caminho)
      } catch {
        // outro processo pode ter apagado: sem problema
      }
    }
  }

  /** Caminho absoluto de um caminho relativo gerado pelo servidor; recusa qualquer outro. */
  resolver(caminhoRelativo: string): string {
    if (!CAMINHO_VALIDO.test(caminhoRelativo)) throw new Error('Caminho de arquivo inválido.')
    const absoluto = resolve(this.raiz, caminhoRelativo)
    const dentro = relative(this.raiz, absoluto)
    if (dentro.startsWith('..') || dentro.split(sep).includes('..')) throw new Error('Caminho de arquivo inválido.')
    return absoluto
  }

  /** Grava o fluxo num arquivo temporário, contando os bytes; passou de `maximo`, apaga e recusa. */
  async receber(fluxo: NodeJS.ReadableStream, maximo: number): Promise<ArquivoTemporario> {
    await mkdir(this.pastaTemporaria, { recursive: true, mode: 0o700 })
    const caminho = join(this.pastaTemporaria, `${randomUUID()}.part`)
    let tamanho = 0
    const contador = new Transform({
      transform(pedaco: Buffer, _codificacao, ok) {
        tamanho += pedaco.length
        if (tamanho > maximo) return ok(new ArquivoGrandeDemais())
        ok(null, pedaco)
      },
    })
    try {
      await pipeline(fluxo, contador, createWriteStream(caminho, { flags: 'wx', mode: 0o600 }))
      return { caminho, tamanho }
    } catch (e) {
      await this.descartar(caminho)
      throw e
    }
  }

  /** Move o temporário para o destino definitivo (rename atômico, mesmo volume). */
  async promover(temporario: string, caminhoRelativo: string): Promise<void> {
    const destino = this.resolver(caminhoRelativo)
    await mkdir(dirname(destino), { recursive: true, mode: 0o700 })
    await rename(temporario, destino)
  }

  /** Apaga um temporário (ignora se já não existe). */
  async descartar(caminho: string): Promise<void> {
    try {
      await unlink(caminho)
    } catch (e) {
      if (!ausente(e)) throw e
    }
  }

  /** Apaga um arquivo definitivo (ignora se já não existe). */
  async remover(caminhoRelativo: string): Promise<void> {
    await this.descartar(this.resolver(caminhoRelativo))
  }

  /** Abre para leitura; `null` se o arquivo não existe. */
  async abrir(caminhoRelativo: string): Promise<{ fluxo: ReadStream; tamanho: number } | null> {
    const caminho = this.resolver(caminhoRelativo)
    try {
      const fh = await open(caminho, 'r')
      const { size } = await fh.stat()
      return { fluxo: createReadStream(caminho, { fd: fh }), tamanho: size }
    } catch (e) {
      if (ausente(e)) return null
      throw e
    }
  }

  /** Só para os testes: o arquivo definitivo existe? */
  async existe(caminhoRelativo: string): Promise<boolean> {
    try {
      await stat(this.resolver(caminhoRelativo))
      return true
    } catch (e) {
      if (ausente(e)) return false
      throw e
    }
  }
}
