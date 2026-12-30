// Envia um e-mail de teste pelo SMTP configurado no .env.
// Uso: npm run email:testar -- destinatario@exemplo.com.br
// Não imprime senha, host nem o endereço: só "enviado" ou o código genérico da falha.
import { emailSmtp } from '../src/auth/email.js'
import { lerConfig, smtpDaConfig } from '../src/config.js'

const para = process.argv[2]
if (!para) {
  console.error('Uso: npm run email:testar -- destinatario@exemplo.com.br')
  process.exit(2)
}
const smtp = smtpDaConfig(lerConfig())
if (!smtp) {
  console.error('SMTP não configurado: defina as variáveis SMTP_* no .env.')
  process.exit(2)
}
let codigo = ''
try {
  await emailSmtp(smtp, (c) => (codigo = c))({
    tipo: 'convite',
    para,
    assunto: 'Netuno ERP: teste de e-mail',
    texto: 'Se você recebeu esta mensagem, o envio por SMTP está funcionando.',
  })
  console.log('enviado')
} catch {
  console.error(`falha no envio: ${codigo || 'DESCONHECIDO'}`)
  process.exit(1)
}
