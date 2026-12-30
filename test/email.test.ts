import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { after, before, describe, it } from 'node:test'
import { SMTPServer } from 'smtp-server'
import { enviarConvite, criarContaConvidada } from '../src/auth/convite.js'
import { emailSmtp, enderecoValido, htmlDoTexto, textoConvite, textoRedefinicao, type CodigoFalhaEmail, type ConfigSmtp } from '../src/auth/email.js'
import { lerConfig, smtpDaConfig } from '../src/config.js'
import { Cliente, ORIGEM, criarCenario, motivoPular } from './auxiliar-auth.js'

const key = readFileSync(new URL('./fixtures/smtp-teste.key', import.meta.url))
const cert = readFileSync(new URL('./fixtures/smtp-teste.crt', import.meta.url))

interface Recebido {
  de: string
  para: string[]
  bruto: string
}

/** Servidor SMTP falso local (porta efêmera, certificado autoassinado de teste). */
async function subirServidor(opcoes: { starttls?: boolean; implicito?: boolean } = {}) {
  const recebidos: Recebido[] = []
  const comTls = opcoes.starttls !== false
  const servidor = new SMTPServer({
    secure: opcoes.implicito === true,
    key,
    cert,
    authOptional: false,
    hideSTARTTLS: !comTls && !opcoes.implicito,
    disabledCommands: comTls || opcoes.implicito ? [] : ['STARTTLS'],
    allowInsecureAuth: false,
    logger: false,
    onAuth(auth, _sessao, cb) {
      if (auth.username === 'usuario@exemplo.com' && auth.password === 'senha-de-app') cb(null, { user: 1 })
      else cb(new Error('credenciais'))
    },
    onData(stream, sessao, cb) {
      const partes: Buffer[] = []
      stream.on('data', (p: Buffer) => partes.push(p))
      stream.on('end', () => {
        recebidos.push({
          de: sessao.envelope.mailFrom ? sessao.envelope.mailFrom.address : '',
          para: sessao.envelope.rcptTo.map((r) => r.address),
          bruto: Buffer.concat(partes).toString('utf8'),
        })
        cb()
      })
    },
  })
  await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok))
  const porta = (servidor.server.address() as AddressInfo).port
  return { recebidos, porta, fechar: () => new Promise<void>((ok) => servidor.close(() => ok())) }
}

const cfg = (porta: number, extra: Partial<ConfigSmtp> = {}): ConfigSmtp => ({
  host: 'localhost',
  port: porta,
  usuario: 'usuario@exemplo.com',
  senha: 'senha-de-app',
  remetenteNome: 'Netuno ERP',
  remetenteEndereco: 'netuno@exemplo.com',
  modoTls: 'starttls',
  tlsCa: cert.toString(),
  ...extra,
})

/** Decodifica quoted-printable o suficiente para achar o link no corpo. */
const decodificar = (bruto: string) => bruto.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))

describe('SMTP (servidor falso local)', () => {
  const abertos: Array<() => Promise<void>> = []
  after(async () => {
    for (const f of abertos) await f()
  })
  const servidor = async (o?: Parameters<typeof subirServidor>[0]) => {
    const s = await subirServidor(o)
    abertos.push(s.fechar)
    return s
  }

  it('convite e redefinição chegam ao destinatário com o link correto (STARTTLS)', async () => {
    const s = await servidor()
    const enviar = emailSmtp(cfg(s.porta))
    const linkConvite = `${ORIGEM}/redefinir-senha?token=abc_DEF-123&convite=1`
    const linkReset = `${ORIGEM}/redefinir-senha?token=zzz_999-xyz`
    await enviar({ tipo: 'convite', para: 'pessoa@exemplo.com.br', ...textoConvite(linkConvite) })
    await enviar({ tipo: 'redefinicao_senha', para: 'pessoa@exemplo.com.br', ...textoRedefinicao(linkReset) })
    assert.equal(s.recebidos.length, 2)
    assert.deepEqual(s.recebidos[0]!.para, ['pessoa@exemplo.com.br'])
    assert.equal(s.recebidos[0]!.de, 'netuno@exemplo.com')
    assert.ok(decodificar(s.recebidos[0]!.bruto).includes(linkConvite))
    assert.ok(decodificar(s.recebidos[1]!.bruto).includes(linkReset))
    assert.match(s.recebidos[0]!.bruto, /Content-Type: text\/html/)
  })

  it('TLS implícito (465) funciona', async () => {
    const s = await servidor({ implicito: true })
    await emailSmtp(cfg(s.porta, { modoTls: 'implicito' }))({ tipo: 'convite', para: 'a@exemplo.com.br', assunto: 'x', texto: 'oi' })
    assert.equal(s.recebidos.length, 1)
  })

  it('exige STARTTLS: servidor sem TLS é recusado e nada é enviado em texto puro', async () => {
    const s = await servidor({ starttls: false })
    const codigos: CodigoFalhaEmail[] = []
    await assert.rejects(emailSmtp(cfg(s.porta), (c) => codigos.push(c))({ tipo: 'convite', para: 'a@exemplo.com.br', assunto: 'x', texto: 'segredo-do-corpo' }))
    assert.equal(s.recebidos.length, 0)
    assert.equal(codigos.length, 1)
  })

  it('certificado não confiável é recusado (verificação ligada)', async () => {
    const s = await servidor()
    const { tlsCa: _ca, ...semCa } = cfg(s.porta)
    await assert.rejects(emailSmtp(semCa)({ tipo: 'convite', para: 'a@exemplo.com.br', assunto: 'x', texto: 'oi' }))
    assert.equal(s.recebidos.length, 0)
  })

  it('credencial errada: falha com código genérico, sem dado na mensagem', async () => {
    const s = await servidor()
    const codigos: CodigoFalhaEmail[] = []
    const erro = await emailSmtp(cfg(s.porta, { senha: 'errada-xyz' }), (c) => codigos.push(c))({
      tipo: 'convite',
      para: 'sigilo@exemplo.com.br',
      assunto: 'x',
      texto: `${ORIGEM}/token-secreto`,
    }).catch((e: Error) => e)
    assert.ok(erro instanceof Error)
    assert.deepEqual(codigos, ['AUTENTICACAO'])
    for (const proibido of ['sigilo', 'token-secreto', 'errada-xyz', 'senha-de-app']) assert.equal(String(erro.message).includes(proibido), false, proibido)
  })

  it('CRLF e lixo no destinatário são recusados antes de qualquer conexão', async () => {
    const s = await servidor()
    const enviar = emailSmtp(cfg(s.porta))
    for (const para of [
      'a@exemplo.com.br\r\nBcc: vitima@exemplo.com',
      'a@exemplo.com.br\nBcc: v@exemplo.com',
      'a@exemplo.com.br, b@exemplo.com.br',
      'Nome <a@exemplo.com.br>',
      '"a b"@exemplo.com.br',
      'a@exemplo.com.br;b@exemplo.com.br',
      '',
    ]) {
      await assert.rejects(enviar({ tipo: 'convite', para, assunto: 'x', texto: 'oi' }), /DESTINATARIO_INVALIDO/, JSON.stringify(para))
    }
    assert.equal(s.recebidos.length, 0)
    assert.equal(enderecoValido('maria.silva+tag@exemplo.com.br'), true)
  })

  it('assunto com CRLF não injeta cabeçalho', async () => {
    const s = await servidor()
    await emailSmtp(cfg(s.porta))({ tipo: 'convite', para: 'a@exemplo.com.br', assunto: 'Oi\r\nBcc: v@exemplo.com', texto: 'oi' })
    const cabecalho = s.recebidos[0]!.bruto.split(/\r?\n\r?\n/)[0]!
    assert.equal(/^Bcc:/im.test(cabecalho), false)
  })

  it('HTML escapa o conteúdo e não tem conteúdo ativo', () => {
    const h = htmlDoTexto('<script>alert(1)</script>\n\nhttps://x.example/a?b=1&c="2"')
    assert.equal(h.includes('<script'), false)
    assert.match(h, /&lt;script&gt;/)
    assert.match(h, /<a href="https:\/\/x\.example\/a\?b=1&amp;c=&quot;2&quot;">/)
  })

  it('servidor inexistente: tempo/ conexão falham com código, sem vazar', async () => {
    const s = await subirServidor()
    await s.fechar()
    const codigos: CodigoFalhaEmail[] = []
    await assert.rejects(emailSmtp(cfg(s.porta), (c) => codigos.push(c))({ tipo: 'convite', para: 'a@exemplo.com.br', assunto: 'x', texto: 'oi' }))
    assert.deepEqual(codigos, ['CONEXAO'])
  })
})

describe('configuração SMTP', () => {
  const base = { BETTER_AUTH_SECRET: 'x'.repeat(32) }
  const smtp = {
    SMTP_HOST: 'smtp.gmail.com',
    SMTP_PORT: '587',
    SMTP_USUARIO: 'netuno@exemplo.com',
    SMTP_SENHA: 'valor-secreto-123',
    SMTP_REMETENTE_NOME: 'Netuno ERP',
    SMTP_REMETENTE_ENDERECO: 'netuno@exemplo.com',
  }

  it('produção sem SMTP falha na inicialização, citando só nomes de variáveis', () => {
    assert.throws(
      () => lerConfig({ ...base, NODE_ENV: 'production', ARMAZENAMENTO_DIR: process.platform === 'win32' ? 'C:\\a' : '/srv/a' }),
      (e: Error) => /SMTP_HOST/.test(e.message) && /SMTP_SENHA/.test(e.message),
    )
  })

  it('desenvolvimento sem SMTP: segue com arquivo (smtpDaConfig nulo)', () => {
    assert.equal(smtpDaConfig(lerConfig({ ...base, SMTP_HOST: '', SMTP_PORT: '', SMTP_SENHA: '' })), null)
    assert.equal(smtpDaConfig(lerConfig(base)), null)
  })

  it('tudo ou nada: SMTP parcial é recusado sem imprimir valores', () => {
    assert.throws(
      () => lerConfig({ ...base, SMTP_HOST: 'smtp.gmail.com', SMTP_SENHA: 'valor-secreto-123' }),
      (e: Error) => /SMTP_USUARIO/.test(e.message) && !e.message.includes('valor-secreto-123') && !e.message.includes('smtp.gmail.com'),
    )
  })

  it('modo TLS: 587 STARTTLS, 465 implícito, outras portas exigem escolha; texto puro não existe', () => {
    assert.equal(smtpDaConfig(lerConfig({ ...base, ...smtp }))!.modoTls, 'starttls')
    assert.equal(smtpDaConfig(lerConfig({ ...base, ...smtp, SMTP_PORT: '465' }))!.modoTls, 'implicito')
    assert.throws(() => lerConfig({ ...base, ...smtp, SMTP_PORT: '25' }), /SMTP_MODO_TLS/)
    assert.equal(smtpDaConfig(lerConfig({ ...base, ...smtp, SMTP_PORT: '2525', SMTP_MODO_TLS: 'starttls' }))!.port, 2525)
    for (const modo of ['nenhum', 'false', 'none', 'texto']) assert.throws(() => lerConfig({ ...base, ...smtp, SMTP_MODO_TLS: modo }), /SMTP_MODO_TLS/)
  })

  it('remetente com CRLF ou ângulos é recusado', () => {
    assert.throws(() => lerConfig({ ...base, ...smtp, SMTP_REMETENTE_NOME: 'Netuno\r\nBcc: x@y.com' }), /SMTP_REMETENTE_NOME/)
    assert.throws(() => lerConfig({ ...base, ...smtp, SMTP_REMETENTE_ENDERECO: 'a@b.com>\r\nX: y' }), /SMTP_REMETENTE_ENDERECO/)
  })
})

describe('falha de SMTP nas rotas (banco de teste)', { skip: motivoPular }, () => {
  const codigos: CodigoFalhaEmail[] = []
  const enviarComFalha = emailSmtp(cfg(1, { host: '127.0.0.1' }), (c) => codigos.push(c))
  const cenario = criarCenario({ enviarEmail: enviarComFalha })
  let capturado = ''
  const escritaOriginal = process.stderr.write.bind(process.stderr)
  const stdoutOriginal = process.stdout.write.bind(process.stdout)

  before(() => {
    const capturar = (orig: typeof process.stderr.write) =>
      ((trecho: string | Uint8Array, ...resto: unknown[]) => {
        capturado += String(trecho)
        return (orig as (...a: unknown[]) => boolean)(trecho, ...resto)
      }) as typeof process.stderr.write
    process.stderr.write = capturar(escritaOriginal)
    process.stdout.write = capturar(stdoutOriginal)
  })
  after(() => {
    process.stderr.write = escritaOriginal
    process.stdout.write = stdoutOriginal
  })

  it('request-password-reset: resposta igual com envio falhando, sem dado no log', async () => {
    const app = await cenario.app()
    try {
      const { email } = await cenario.criarUsuario()
      const redirectTo = `${ORIGEM}/redefinir-senha`
      const c = new Cliente(app)
      const r1 = await c.post('/api/auth/request-password-reset', { email, redirectTo })
      const r2 = await c.post('/api/auth/request-password-reset', { email: `nao-existe-${Date.now()}@exemplo.com.br`, redirectTo })
      assert.equal(r1.statusCode, 200)
      assert.equal(r1.statusCode, r2.statusCode)
      assert.equal(r1.body, r2.body)
      assert.deepEqual(codigos, ['CONEXAO'])
      assert.equal(capturado.includes(email), false)
      assert.equal(/token=/.test(capturado), false)
    } finally {
      await app.close()
    }
  })

  it('convite: falha de envio devolve false e não vaza endereço nem token', async () => {
    const { authId } = await criarContaConvidada(cenario.auth, { nome: 'Convidada', email: `conv-${Date.now()}@exemplo.com.br` })
    const email = `conv-${Date.now()}@exemplo.com.br`
    const ok = await enviarConvite(cenario.auth, enviarComFalha, ORIGEM, { authId, email })
    assert.equal(ok, false)
    assert.equal(capturado.includes(email), false)
    assert.equal(/token=/.test(capturado), false)
  })
})
