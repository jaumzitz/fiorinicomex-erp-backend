// Leitura de dados no terminal para os scripts de administração.
import readline from 'node:readline/promises'

export async function perguntar(texto: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    return (await rl.question(texto)).trim()
  } finally {
    rl.close()
  }
}

/** Lê uma linha sem ecoar. Exige terminal interativo. */
export function perguntarOculto(texto: string, variavelAlternativa: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error(`Terminal não interativo: defina ${variavelAlternativa} no ambiente.`)
  }
  return new Promise((resolve, reject) => {
    process.stdout.write(texto)
    const entrada = process.stdin
    let valor = ''
    entrada.setRawMode(true)
    entrada.resume()
    entrada.setEncoding('utf8')
    const fim = () => {
      entrada.setRawMode(false)
      entrada.pause()
      entrada.removeListener('data', aoTecla)
      process.stdout.write('\n')
    }
    const aoTecla = (tecla: string) => {
      for (const c of tecla) {
        if (c === '\r' || c === '\n') {
          fim()
          return resolve(valor)
        }
        if (c === '\u0003') {
          fim()
          return reject(new Error('Cancelado.'))
        }
        if (c === '\u007f' || c === '\b') valor = valor.slice(0, -1)
        else valor += c
      }
    }
    entrada.on('data', aoTecla)
  })
}
