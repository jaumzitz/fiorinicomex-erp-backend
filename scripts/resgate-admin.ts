// Break-glass: devolve o acesso de uma conta interna que perdeu o TOTP e/ou a
// senha. Roda só no servidor (precisa do .env e do banco); não há rota HTTP.
// Uso:
//   npm run admin:resgate -- --totp            apaga o TOTP (novo cadastro no próximo login)
//   npm run admin:resgate -- --senha           define uma nova senha
//   npm run admin:resgate -- --totp --senha    os dois
// E-mail: NETUNO_RESGATE_EMAIL ou perguntado. Nova senha: NETUNO_RESGATE_SENHA ou
// lida de forma oculta (nunca por argumento). Encerra as sessões da conta e
// grava `auth.resgate` na auditoria. Vale reiniciar a API depois: os limites
// de tentativa de login ficam em memória.
import { criarAuth } from '../src/auth/auth.js'
import { emailDescartado } from '../src/auth/email.js'
import { ErroResgate, resgatarUsuario } from '../src/auth/resgate.js'
import { criarBanco } from '../src/banco/conexao.js'
import { urlBanco } from '../src/banco/url.js'
import { lerConfig } from '../src/config.js'
import { perguntar, perguntarOculto } from './terminal.js'

const args = new Set(process.argv.slice(2))
const desconhecido = [...args].filter((a) => a !== '--totp' && a !== '--senha')
const config = lerConfig()
const db = criarBanco({ url: urlBanco({ papel: 'app' }), max: 2 })
let codigo = 0
try {
  if (desconhecido.length > 0 || (!args.has('--totp') && !args.has('--senha'))) {
    throw new ErroResgate('Use --totp, --senha ou os dois. Ex.: npm run admin:resgate -- --totp --senha')
  }
  const email = process.env.NETUNO_RESGATE_EMAIL ?? (await perguntar('E-mail da conta: '))
  let novaSenha: string | undefined
  if (args.has('--senha')) {
    novaSenha = process.env.NETUNO_RESGATE_SENHA
    if (!novaSenha) {
      novaSenha = await perguntarOculto('Nova senha (12 a 128 caracteres): ', 'NETUNO_RESGATE_SENHA')
      if (novaSenha !== (await perguntarOculto('Repita a senha: ', 'NETUNO_RESGATE_SENHA'))) {
        throw new ErroResgate('As senhas não coincidem.')
      }
    }
  }
  if (process.env.NETUNO_RESGATE_CONFIRMAR !== 'sim') {
    const resposta = await perguntar('Isto apaga as sessões da conta e altera o acesso. Digite RESGATAR para continuar: ')
    if (resposta !== 'RESGATAR') throw new ErroResgate('Cancelado.')
  }
  await resgatarUsuario(db, criarAuth({ db, config, enviarEmail: emailDescartado }), {
    email,
    resetarTotp: args.has('--totp'),
    novaSenha,
  })
  console.log(
    `Pronto. ${args.has('--totp') ? 'O TOTP foi apagado: cadastre um novo no próximo login. ' : ''}${novaSenha ? 'A senha foi alterada. ' : ''}As sessões da conta foram encerradas.`,
  )
} catch (e) {
  console.error(e instanceof ErroResgate || e instanceof Error ? e.message : 'Falha inesperada.')
  codigo = 1
} finally {
  await db.destroy()
}
process.exit(codigo)
