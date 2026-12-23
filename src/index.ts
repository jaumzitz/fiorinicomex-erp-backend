import { criarApp } from './app.js'
import { criarAuth } from './auth/auth.js'
import { emailDescartado, emailEmArquivo } from './auth/email.js'
import { bancoResponde, criarBanco } from './banco/conexao.js'
import { urlBanco } from './banco/url.js'
import { lerConfig } from './config.js'

const config = lerConfig()
const db = criarBanco({ url: urlBanco({ papel: 'app' }) })
// Sem SMTP ainda: em desenvolvimento o e-mail vai para arquivo (pasta fora do git);
// em produção é descartado, sem conteúdo no log.
const enviarEmail = config.NODE_ENV === 'production' ? emailDescartado : emailEmArquivo(config.EMAIL_DEV_DIR)
const auth = criarAuth({ db, config, enviarEmail })
const app = await criarApp({
  bancoOk: () => bancoResponde(db),
  logLevel: config.LOG_LEVEL,
  auth: {
    db,
    auth,
    urlPublica: config.URL_PUBLICA,
    enviarEmail,
    armazenamentoDir: config.ARMAZENAMENTO_DIR,
    origensPermitidas: config.ORIGENS_PERMITIDAS,
    trustProxy: config.TRUST_PROXY,
  },
})

async function encerrar() {
  await app.close()
  await db.destroy()
  process.exit(0)
}
process.once('SIGINT', () => void encerrar())
process.once('SIGTERM', () => void encerrar())

await app.listen({ host: config.HOST, port: config.PORT })
