// Define o número que o PRÓXIMO PI vai receber (ex.: ao entrar em produção
// continuando uma numeração existente). Roda só no servidor, com o .env.
// Uso: npm run pi:definir-proximo -- 1050
// Recusa valor menor ou igual ao maior PI já gravado. Grava `pi.numeracao_definida`
// na auditoria (sem usuário: origem script_local).
import { registrarAuditoria } from '../src/auth/auditoria.js'
import { criarBanco } from '../src/banco/conexao.js'
import {
  NUMERO_PI_MAXIMO,
  NumeroPiAbaixoDoMinimo,
  definirProximoNumeroPi,
  lerMaiorNumeroPi,
  lerProximoNumeroPi,
} from '../src/banco/numeracao-pi.js'
import { urlBanco } from '../src/banco/url.js'

const arg = process.argv[2]
let codigo = 0
if (process.argv.length !== 3 || !arg || !/^\d{1,9}$/.test(arg) || Number(arg) < 1 || Number(arg) > NUMERO_PI_MAXIMO) {
  console.error(`Uso: npm run pi:definir-proximo -- <n>   (inteiro de 1 a ${NUMERO_PI_MAXIMO})`)
  process.exit(2)
}
const n = Number(arg)
const db = criarBanco({ url: urlBanco({ papel: 'app' }), max: 2 })
try {
  const anterior = await db.transaction().execute(async (trx) => {
    const antes = await definirProximoNumeroPi(trx, n)
    await registrarAuditoria(trx, {
      acao: 'pi.numeracao_definida',
      entidade: 'processos',
      valorAnterior: { proximoNumeroPi: antes },
      valorNovo: { proximoNumeroPi: n, origem: 'script_local' },
    })
    return antes
  })
  console.log(`Pronto. O próximo PI será PI-${n} (antes: PI-${anterior}).`)
} catch (e) {
  if (e instanceof NumeroPiAbaixoDoMinimo) {
    const maior = await lerMaiorNumeroPi(db).catch(() => null)
    const proximo = await lerProximoNumeroPi(db).catch(() => null)
    console.error(
      `Recusado: o número precisa ser maior que o maior PI existente${maior === null ? '' : ` (PI-${maior})`}.${proximo === null ? '' : ` O próximo atual é PI-${proximo}.`}`,
    )
  } else {
    console.error('Falha ao definir o próximo número.')
  }
  codigo = 1
} finally {
  await db.destroy()
}
process.exit(codigo)
