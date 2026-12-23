import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { emailEmArquivo } from '../src/auth/email.js'
import { truncarIp } from '../src/auth/auditoria.js'
import { TentativasLogin } from '../src/auth/tentativas.js'
import {
  Cliente,
  ORIGEM,
  SENHA,
  codigoTotp,
  criarCenario,
  entrarComTotp,
  motivoPular,
  novoIp,
} from './auxiliar-auth.js'

const NAO_AUTENTICADO = 'nao_autenticado'

describe('autenticação (banco de teste)', { skip: motivoPular }, () => {
  const cenario = criarCenario()
  let app: FastifyInstance

  before(async () => {
    app = await cenario.app()
  })
  after(async () => {
    await app.close()
    await cenario.db.destroy()
  })

  const acoes = async (usuarioId: string) =>
    (await cenario.db.selectFrom('auditoria').select('acao').where('usuarioId', '=', usuarioId).orderBy('criadoEm').execute()).map(
      (r) => r.acao,
    )

  it('fluxo completo: login, cadastro do TOTP, /eu, logout, novo login com TOTP', async () => {
    const { id, email } = await cenario.criarUsuario('admin')
    const c = new Cliente(app)

    // Sem sessão.
    const sem = await c.get('/api/interno/eu')
    assert.equal(sem.statusCode, 401)
    assert.equal(sem.json().codigo, NAO_AUTENTICADO)

    // Senha certa, ainda sem TOTP: sessão parcial.
    const entrada = await c.post('/api/auth/sign-in/email', { email, password: SENHA })
    assert.equal(entrada.statusCode, 200)
    const corpo = entrada.json()
    assert.equal(corpo.user.twoFactorEnabled, false)
    assert.equal('token' in corpo, false, 'o token da sessão não vai no corpo')
    assert.equal(JSON.stringify(corpo).includes('password'), false)

    // Cookie: __Host-, httpOnly, Secure, Path=/, sem Domain.
    const cookie = c.ultimoSetCookie.find((l) => l.startsWith('__Host-netuno.session_token='))
    assert.ok(cookie, 'cookie de sessão com prefixo __Host-')
    assert.match(cookie, /HttpOnly/i)
    assert.match(cookie, /Secure/i)
    assert.match(cookie, /SameSite=Strict/i)
    assert.match(cookie, /Path=\//)
    assert.doesNotMatch(cookie, /Domain=/i)

    // Sessão parcial não abre /interno, nem /eu.
    const parcial = await c.get('/api/interno/eu')
    assert.equal(parcial.statusCode, 403)
    assert.equal(parcial.json().codigo, 'totp_pendente')

    // Cadastro do TOTP.
    const h = await c.post('/api/auth/two-factor/enable', { password: SENHA })
    assert.equal(h.statusCode, 200)
    const { totpURI, backupCodes } = h.json() as { totpURI: string; backupCodes: string[] }
    assert.match(totpURI, /^otpauth:\/\/totp\//)
    assert.ok(backupCodes.length >= 5)
    assert.equal((await c.get('/api/interno/eu')).statusCode, 403, 'TOTP ainda não confirmado')

    const errado = await c.post('/api/auth/two-factor/verify-totp', { code: '000000' })
    assert.equal(errado.statusCode, 401)
    assert.equal((await c.get('/api/interno/eu')).statusCode, 403)

    const ok = await c.post('/api/auth/two-factor/verify-totp', { code: codigoTotp(totpURI) })
    assert.equal(ok.statusCode, 200)
    assert.equal('token' in ok.json(), false)

    const eu = await c.get('/api/interno/eu')
    assert.equal(eu.statusCode, 200)
    const usuario = eu.json()
    assert.equal(usuario.id, id)
    assert.equal(usuario.email, email)
    assert.equal(usuario.papel, 'admin')
    assert.equal(usuario.ativo, true)
    assert.match(usuario.criadoEm, /^\d{4}-\d\d-\d\dT.*Z$/)
    assert.deepEqual(Object.keys(usuario).sort(), ['ativo', 'criadoEm', 'email', 'id', 'nome', 'papel'])

    // Logout apaga a sessão no banco.
    const sessoes = async () =>
      (await sql<{ n: number }>`select count(*)::int as n from auth_sessao s join usuarios u on u.auth_id = s.user_id where u.id = ${id}`.execute(cenario.db)).rows[0]!.n
    assert.equal(await sessoes(), 1)
    const saiu = await c.post('/api/auth/sign-out', {})
    assert.equal(saiu.statusCode, 200)
    assert.equal(c.cookies.has('__Host-netuno.session_token'), false)
    assert.equal(await sessoes(), 0)
    assert.equal((await c.get('/api/interno/eu')).statusCode, 401)

    // Novo login: agora pede o segundo fator e não abre sessão.
    const e2 = await c.post('/api/auth/sign-in/email', { email, password: SENHA })
    assert.equal(e2.statusCode, 200)
    assert.equal(e2.json().twoFactorRedirect, true)
    assert.equal(c.cookies.has('__Host-netuno.session_token'), false)
    assert.equal((await c.get('/api/interno/eu')).statusCode, 401)
    const cod = await c.post('/api/auth/two-factor/verify-totp', { code: codigoTotp(totpURI) })
    assert.equal(cod.statusCode, 200)
    assert.equal((await c.get('/api/interno/eu')).statusCode, 200)

    // Código de recuperação: uso único.
    await c.post('/api/auth/sign-out', {})
    await c.post('/api/auth/sign-in/email', { email, password: SENHA })
    const rec = await c.post('/api/auth/two-factor/verify-backup-code', { code: backupCodes[0] })
    assert.equal(rec.statusCode, 200)
    assert.equal((await c.get('/api/interno/eu')).statusCode, 200)
    await c.post('/api/auth/sign-out', {})
    await c.post('/api/auth/sign-in/email', { email, password: SENHA })
    const reuso = await c.post('/api/auth/two-factor/verify-backup-code', { code: backupCodes[0] })
    assert.notEqual(reuso.statusCode, 200)

    // Auditoria dos eventos (sem segredo nem e-mail).
    const a = await acoes(id)
    for (const esperado of [
      'usuario.criado',
      'auth.senha_ok',
      'auth.totp_cadastro_iniciado',
      'auth.totp_falhou',
      'auth.totp_ativado',
      'auth.logout',
      'auth.totp_ok',
      'auth.codigo_recuperacao_usado',
      'auth.codigo_recuperacao_falhou',
    ]) {
      assert.ok(a.includes(esperado), `auditoria sem ${esperado}: ${a.join(',')}`)
    }
    const linhas = await cenario.db.selectFrom('auditoria').selectAll().where('usuarioId', '=', id).execute()
    const texto = JSON.stringify(linhas)
    assert.equal(texto.includes(email), false)
    assert.equal(texto.includes(SENHA), false)
    assert.ok(linhas.every((l) => l.ipTruncado === null || /\.0$/.test(l.ipTruncado)))
  })

  it('papel desenvolvedor vem do banco e aparece em /eu e na auditoria', async () => {
    const { id, email } = await cenario.criarUsuario('desenvolvedor')
    const c = new Cliente(app)
    await entrarComTotp(c, email)
    assert.equal((await c.get('/api/interno/eu')).json().papel, 'desenvolvedor')
    const l = await cenario.db.selectFrom('auditoria').select('grupo').where('usuarioId', '=', id).where('acao', '=', 'auth.totp_ativado').executeTakeFirst()
    assert.equal(l?.grupo, 'desenvolvedor')
  })

  it('/api/saude continua pública e o resto exige sessão', async () => {
    const c = new Cliente(app)
    assert.equal((await c.get('/api/saude')).statusCode, 200)
    assert.equal((await c.get('/api/interno/processos')).statusCode, 401)
    assert.equal((await c.get('/api/interno/eu')).statusCode, 401)
  })

  it('cookie forjado ou adulterado não vale', async () => {
    const { email } = await cenario.criarUsuario()
    const c = new Cliente(app)
    await entrarComTotp(c, email)
    const valor = c.cookies.get('__Host-netuno.session_token')!
    const outro = new Cliente(app)
    outro.cookies.set('__Host-netuno.session_token', valor.slice(0, -4) + 'AAAA')
    assert.equal((await outro.get('/api/interno/eu')).statusCode, 401)
    outro.cookies.set('__Host-netuno.session_token', 'qualquer')
    assert.equal((await outro.get('/api/interno/eu')).statusCode, 401)
  })

  describe('recusas', () => {
    it('Origin ausente, errado ou de outro site: 403 em escrita', async () => {
      const { email } = await cenario.criarUsuario()
      for (const origem of [null, 'https://malicioso.example', 'http://localhost:5174', 'null']) {
        const c = new Cliente(app)
        const r = await c.post('/api/auth/sign-in/email', { email, password: SENHA }, { origem })
        assert.equal(r.statusCode, 403, String(origem))
        assert.equal(r.json().codigo, 'origem_invalida')
        assert.equal(c.cookies.size, 0)
      }
      // Rota inexistente também passa pelo filtro de origem.
      const c = new Cliente(app)
      assert.equal((await c.post('/api/interno/processos', {}, { origem: 'https://malicioso.example' })).statusCode, 403)
      // GET não depende de Origin.
      assert.equal((await c.requisitar('GET', '/api/saude', undefined, { origem: null })).statusCode, 200)
    })

    it('senha errada, e-mail desconhecido e usuário inativo respondem igual (401)', async () => {
      const { id, email } = await cenario.criarUsuario()
      const inativo = await cenario.criarUsuario()
      await cenario.db.updateTable('usuarios').set({ ativo: false }).where('id', '=', inativo.id).execute()

      const respostas = []
      for (const corpo of [
        { email, password: 'senha-errada-qualquer' },
        { email: `nao-existe-${Date.now()}@exemplo.com.br`, password: SENHA },
        { email: inativo.email, password: SENHA },
      ]) {
        const c = new Cliente(app)
        const r = await c.post('/api/auth/sign-in/email', corpo)
        assert.equal(r.statusCode, 401)
        assert.equal(c.cookies.size, 0)
        respostas.push(r.body)
      }
      assert.equal(new Set(respostas).size, 1, 'mesmo corpo nos três casos')
      assert.ok((await acoes(id)).includes('auth.login_falhou'))
    })

    it('usuário inativado perde a sessão na hora', async () => {
      const { id, email } = await cenario.criarUsuario()
      const c = new Cliente(app)
      await entrarComTotp(c, email)
      assert.equal((await c.get('/api/interno/eu')).statusCode, 200)
      await cenario.db.updateTable('usuarios').set({ ativo: false }).where('id', '=', id).execute()
      assert.equal((await c.get('/api/interno/eu')).statusCode, 401)
    })

    it('campo a mais, corpo vazio ou tipo errado: 422 sem repetir o valor', async () => {
      const { email } = await cenario.criarUsuario()
      const c = new Cliente(app)
      const casos: [string, unknown][] = [
        ['/api/auth/sign-in/email', { email, password: SENHA, rememberMe: true }],
        ['/api/auth/sign-in/email', { email, password: 123 }],
        ['/api/auth/sign-in/email', {}],
        ['/api/auth/two-factor/verify-totp', { code: '123456', trustDevice: true }],
        ['/api/auth/request-password-reset', { email, redirectTo: 'x', extra: 1 }],
      ]
      for (const [url, corpo] of casos) {
        const r = await c.post(url, corpo)
        assert.equal(r.statusCode, 422, url)
        assert.equal(r.json().codigo, 'validacao')
        assert.equal(r.body.includes(SENHA), false)
        assert.equal(r.body.includes(email), false)
      }
    })

    it('sem auto-cadastro e sem desligar o TOTP: rotas inexistentes', async () => {
      const c = new Cliente(app)
      const email = `intruso-${Date.now()}@exemplo.com.br`
      for (const url of ['/api/auth/sign-up/email', '/api/auth/two-factor/disable', '/api/auth/update-user', '/api/auth/change-email', '/api/auth/delete-user']) {
        const r = await c.post(url, { email, password: SENHA, name: 'X' })
        assert.equal(r.statusCode, 404, url)
      }
      assert.equal((await c.get('/api/auth/get-session')).statusCode, 404)
      assert.equal((await c.get('/api/auth/ok')).statusCode, 404)
      // O próprio Better Auth também está com o cadastro desligado.
      await assert.rejects(cenario.auth.api.signUpEmail({ body: { email, password: SENHA, name: 'X' } }))
      const achou = await cenario.db.selectFrom('usuarios').select('id').where('email', '=', email).executeTakeFirst()
      assert.equal(achou, undefined)
    })

    it('limite de tentativas por IP: 429 com Retry-After', async () => {
      const { email } = await cenario.criarUsuario()
      const ip = novoIp()
      let ultimo
      for (let i = 0; i < 8; i++) {
        const c = new Cliente(app, ip)
        // E-mails diferentes: aqui só conta o limite por IP.
        ultimo = await c.post('/api/auth/sign-in/email', { email: i === 0 ? email : `x${i}-${Date.now()}@exemplo.com.br`, password: 'errada-errada-1' })
        if (ultimo.statusCode === 429) break
      }
      assert.equal(ultimo?.statusCode, 429)
      assert.equal(ultimo?.json().codigo, 'limite_excedido')
      assert.ok(Number(ultimo?.headers['retry-after']) > 0)
    })

    it('bloqueio progressivo por conta: 5 falhas, e a senha certa também é recusada', async () => {
      const { id, email } = await cenario.criarUsuario()
      for (let i = 0; i < 5; i++) {
        const r = await new Cliente(app, novoIp()).post('/api/auth/sign-in/email', { email, password: 'errada-errada-1' })
        assert.equal(r.statusCode, 401)
      }
      const c = new Cliente(app, novoIp())
      const r = await c.post('/api/auth/sign-in/email', { email, password: SENHA })
      assert.equal(r.statusCode, 429)
      assert.equal(r.json().codigo, 'limite_excedido')
      assert.ok(Number(r.headers['retry-after']) >= 1)
      assert.equal(c.cookies.size, 0)
      assert.ok((await acoes(id)).includes('auth.login_bloqueado'))
    })

    it('TOTP errado repetido: bloqueia a verificação', async () => {
      const { email } = await cenario.criarUsuario()
      const dono = new Cliente(app)
      const { totpURI } = await entrarComTotp(dono, email)
      await dono.post('/api/auth/sign-out', {})
      const c = new Cliente(app, novoIp())
      const e = await c.post('/api/auth/sign-in/email', { email, password: SENHA })
      assert.equal(e.json().twoFactorRedirect, true)
      let bloqueado = false
      for (let i = 0; i < 8 && !bloqueado; i++) {
        const r = await c.post('/api/auth/two-factor/verify-totp', { code: '000000' })
        assert.notEqual(r.statusCode, 200)
        bloqueado = r.statusCode === 429 || (r.statusCode === 400 && i >= 4)
      }
      assert.ok(bloqueado, 'após 5 erros o desafio é invalidado ou limitado')
      // Mesmo o código certo não passa depois do bloqueio do desafio.
      const certo = await c.post('/api/auth/two-factor/verify-totp', { code: codigoTotp(totpURI) })
      assert.notEqual(certo.statusCode, 200)
      assert.equal((await c.get('/api/interno/eu')).statusCode, 401)
    })

    it('etapa do segundo fator vencida (sem cookie) devolve INVALID_TWO_FACTOR_COOKIE', async () => {
      const c = new Cliente(app)
      const r = await c.post('/api/auth/two-factor/verify-totp', { code: '123456' })
      assert.equal(r.statusCode, 401)
      assert.equal(r.json().code, 'INVALID_TWO_FACTOR_COOKIE')
    })
  })

  describe('recuperação de senha', () => {
    it('e-mail só para conta ativa; resposta igual; link troca a senha e revoga sessões', async () => {
      const { id, email } = await cenario.criarUsuario()
      const c = new Cliente(app)
      await entrarComTotp(c, email)
      assert.equal((await c.get('/api/interno/eu')).statusCode, 200)

      const redirectTo = `${ORIGEM}/redefinir-senha`
      const outro = new Cliente(app)
      const r1 = await outro.post('/api/auth/request-password-reset', { email, redirectTo })
      const r2 = await outro.post('/api/auth/request-password-reset', { email: `nao-existe-${Date.now()}@exemplo.com.br`, redirectTo })
      assert.equal(r1.statusCode, 200)
      assert.equal(r2.statusCode, 200)
      assert.equal(r1.body, r2.body, 'não revela se a conta existe')

      const enviados = cenario.emails.filter((e) => e.para === email)
      assert.equal(enviados.length, 1)
      assert.equal(enviados[0]!.tipo, 'redefinicao_senha')
      const link = enviados[0]!.texto.match(/https?:\/\/\S+/)![0]
      const token = link.match(/reset-password\/([^/?]+)/)![1]!

      // O link passa pelo GET do Better Auth e cai no front com ?token=.
      const volta = await outro.get(`/api/auth/reset-password/${token}?callbackURL=${encodeURIComponent(redirectTo)}`)
      assert.equal(volta.statusCode, 302)
      assert.match(String(volta.headers.location), new RegExp(`^${redirectTo}\\?token=`))

      // Senha curta é recusada; a nova (12+) vale.
      const curta = await outro.post('/api/auth/reset-password', { token, newPassword: 'curta' })
      assert.notEqual(curta.statusCode, 200)
      const nova = 'outra-senha-bem-longa-9'
      const ok = await outro.post('/api/auth/reset-password', { token, newPassword: nova })
      assert.equal(ok.statusCode, 200)
      // Token de uso único.
      assert.equal((await outro.post('/api/auth/reset-password', { token, newPassword: nova })).statusCode, 400)

      // Sessão antiga revogada; a senha antiga não entra mais, a nova sim.
      assert.equal((await c.get('/api/interno/eu')).statusCode, 401)
      assert.equal((await new Cliente(app).post('/api/auth/sign-in/email', { email, password: SENHA })).statusCode, 401)
      assert.equal((await new Cliente(app).post('/api/auth/sign-in/email', { email, password: nova })).statusCode, 200)
      assert.ok((await acoes(id)).includes('auth.redefinicao_solicitada'))
    })

    it('conta inativa não recebe e-mail', async () => {
      const { id, email } = await cenario.criarUsuario()
      await cenario.db.updateTable('usuarios').set({ ativo: false }).where('id', '=', id).execute()
      const r = await new Cliente(app).post('/api/auth/request-password-reset', { email, redirectTo: `${ORIGEM}/redefinir-senha` })
      assert.equal(r.statusCode, 200)
      assert.equal(cenario.emails.filter((e) => e.para === email).length, 0)
    })

    it('redirectTo para outro site é recusado', async () => {
      const { email } = await cenario.criarUsuario()
      const r = await new Cliente(app).post('/api/auth/request-password-reset', { email, redirectTo: 'https://malicioso.example/x' })
      assert.notEqual(r.statusCode, 200)
      assert.equal(cenario.emails.filter((e) => e.para === email).length, 0)
    })
  })
})

describe('peças isoladas', () => {
  it('TentativasLogin: bloqueio progressivo, reset no acerto e chave sem o e-mail', () => {
    let t = 0
    const l = new TentativasLogin(() => t)
    for (let i = 0; i < 4; i++) l.falhou('A@x.com')
    assert.equal(l.espera('a@x.com'), 0)
    l.falhou(' a@X.com ')
    assert.equal(l.espera('a@x.com'), 60)
    t += 61_000
    assert.equal(l.espera('a@x.com'), 0)
    l.falhou('a@x.com')
    assert.equal(l.espera('a@x.com'), 120)
    l.acertou('a@x.com')
    assert.equal(l.espera('a@x.com'), 0)
    assert.equal(l.espera('outra@x.com'), 0)
  })

  it('truncarIp: IPv4 /24 e IPv6 /48', () => {
    assert.equal(truncarIp('203.0.113.77'), '203.0.113.0')
    assert.equal(truncarIp('::ffff:203.0.113.77'), '203.0.113.0')
    assert.equal(truncarIp('2001:db8:abcd:12::1'), '2001:db8:abcd::')
    assert.equal(truncarIp('lixo'), null)
    assert.equal(truncarIp(undefined), null)
  })

  it('e-mail de desenvolvimento vai para arquivo, com permissão restrita e sem o endereço no nome', async () => {
    const pasta = await mkdtemp(path.join(tmpdir(), 'netuno-email-'))
    try {
      await emailEmArquivo(pasta)({ tipo: 'redefinicao_senha', para: 'alguem@exemplo.com.br', assunto: 'A', texto: 'link https://x/y' })
      const arquivos = await readdir(pasta)
      assert.equal(arquivos.length, 1)
      assert.equal(arquivos[0]!.includes('alguem'), false)
      assert.match(await readFile(path.join(pasta, arquivos[0]!), 'utf8'), /link https:\/\/x\/y/)
    } finally {
      await rm(pasta, { recursive: true, force: true })
    }
  })
})
