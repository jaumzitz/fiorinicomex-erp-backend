import { criarApp } from './app.js'
import { criarAuth } from './auth/auth.js'
import { emailEmArquivo, emailSmtp } from './auth/email.js'
import { bancoResponde, criarBanco } from './banco/conexao.js'
import { urlBanco } from './banco/url.js'
import { lerConfig, smtpDaConfig } from './config.js'

const config = lerConfig()
const db = criarBanco({ url: urlBanco({ papel: 'app' }) })
// Produção exige SMTP (lerConfig já falhou se faltar). Em dev: SMTP se configurado; senão arquivo.
// O log de falha leva só um código genérico, nunca destinatário, link ou resposta do servidor.
const smtp = smtpDaConfig(config)
if (config.NODE_ENV === 'production' && !smtp) throw new Error('Configuração inválida: SMTP_HOST')
const enviarEmail = smtp
  ? emailSmtp(smtp, (codigo) => console.error(JSON.stringify({ nivel: 'erro', msg: 'falha no envio de e-mail', codigo })))
  : emailEmArquivo(config.EMAIL_DEV_DIR)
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
