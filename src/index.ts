import { criarApp } from './app.js'
import { bancoResponde, criarBanco } from './banco/conexao.js'
import { urlBanco } from './banco/url.js'
import { lerConfig } from './config.js'

const config = lerConfig()
const db = criarBanco({ url: urlBanco({ papel: 'app' }) })
const app = await criarApp({ bancoOk: () => bancoResponde(db), logLevel: config.LOG_LEVEL })

async function encerrar() {
  await app.close()
  await db.destroy()
  process.exit(0)
}
process.once('SIGINT', () => void encerrar())
process.once('SIGTERM', () => void encerrar())

await app.listen({ host: config.HOST, port: config.PORT })
