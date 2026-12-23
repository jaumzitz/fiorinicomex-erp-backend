// Cria o primeiro administrador. Uso: npm run admin:criar
//
// Nome e e-mail: variáveis NETUNO_ADMIN_NOME e NETUNO_ADMIN_EMAIL ou perguntados.
// Senha: variável NETUNO_ADMIN_SENHA ou lida de forma oculta no terminal
// (digitada duas vezes). Nunca por argumento de linha de comando e nunca no log.
// O TOTP é cadastrado no primeiro login, pela tela do front.
import readline from 'node:readline/promises'
import { criarAuth } from '../src/auth/auth.js'
import { emailDescartado } from '../src/auth/email.js'
import { ErroCriarUsuario, criarUsuarioInterno } from '../src/auth/usuarios.js'
import { criarBanco } from '../src/banco/conexao.js'
import { urlBanco } from '../src/banco/url.js'
import { lerConfig } from '../src/config.js'

async function perguntar(texto: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    return (await rl.question(texto)).trim()
  } finally {
    rl.close()
  }
}

/** Lê uma linha sem ecoar. Exige terminal interativo. */
function perguntarOculto(texto: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error('Terminal não interativo: defina NETUNO_ADMIN_SENHA no ambiente.')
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

const config = lerConfig()
const db = criarBanco({ url: urlBanco({ papel: 'app' }), max: 2 })
let codigo = 0
try {
  const auth = criarAuth({ db, config, enviarEmail: emailDescartado })

  const ja = await db.selectFrom('usuarios').select('id').limit(1).executeTakeFirst()
  if (ja) throw new ErroCriarUsuario('Já existe usuário cadastrado. Este script só cria o primeiro administrador.')

  const nome = process.env.NETUNO_ADMIN_NOME ?? (await perguntar('Nome: '))
  const email = process.env.NETUNO_ADMIN_EMAIL ?? (await perguntar('E-mail: '))
  let senha = process.env.NETUNO_ADMIN_SENHA
  if (!senha) {
    senha = await perguntarOculto('Senha (12 a 128 caracteres): ')
    if (senha !== (await perguntarOculto('Repita a senha: '))) throw new ErroCriarUsuario('As senhas não coincidem.')
  }

  await criarUsuarioInterno(db, auth, { nome, email, senha }, 'admin')
  console.log('Administrador criado. Entre no sistema e cadastre o TOTP no primeiro acesso.')
} catch (e) {
  console.error(e instanceof ErroCriarUsuario || e instanceof Error ? e.message : 'Falha inesperada.')
  codigo = 1
} finally {
  await db.destroy()
}
process.exit(codigo)
