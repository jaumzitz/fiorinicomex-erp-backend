// Break-glass: reset de TOTP e de senha por script local (sem rota HTTP).
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { ErroResgate, resgatarUsuario } from '../src/auth/resgate.js'
import { Cliente, SENHA, codigoTotp, criarCenario, entrarComTotp, motivoPular } from './auxiliar-auth.js'

const NOVA_SENHA = 'senha-nova-de-resgate-1'

describe('break-glass (banco de teste)', { skip: motivoPular }, () => {
  const cenario = criarCenario()
  let app: FastifyInstance
  before(async () => {
    app = await cenario.app()
  })
  after(async () => {
    await app.close()
    await cenario.db.destroy()
  })

  const contar = async (tabela: 'auth_dois_fatores' | 'auth_sessao', authId: string) =>
    (await sql<{ n: number }>`select count(*)::int as n from ${sql.table(tabela)} where user_id = ${authId}`.execute(cenario.db)).rows[0]!.n

  it('não há rota HTTP de resgate', async () => {
    const c = new Cliente(app)
    for (const url of ['/api/resgate', '/api/interno/resgate', '/api/auth/two-factor/disable', '/api/auth/admin/reset-totp']) {
      const r = await c.post(url, {})
      assert.ok([401, 403, 404].includes(r.statusCode), `${url}: ${r.statusCode}`)
      assert.notEqual(r.statusCode, 200)
    }
  })

  it('apaga o TOTP e define nova senha: cadastra de novo, o acesso antigo morre', async () => {
    const { id, email } = await cenario.criarUsuario('admin')
    const authId = (await cenario.db.selectFrom('usuarios').select('authId').where('id', '=', id).executeTakeFirstOrThrow()).authId!
    const velho = new Cliente(app)
    const { totpURI } = await entrarComTotp(velho, email)
    assert.equal((await velho.get('/api/interno/eu')).statusCode, 200)
    assert.equal(await contar('auth_dois_fatores', authId), 1)

    await resgatarUsuario(cenario.db, cenario.auth, { email: email.toUpperCase(), resetarTotp: true, novaSenha: NOVA_SENHA })

    // A sessão aberta cai e o TOTP some.
    assert.equal((await velho.get('/api/interno/eu')).statusCode, 401)
    assert.equal(await contar('auth_sessao', authId), 0)
    assert.equal(await contar('auth_dois_fatores', authId), 0)

    // Senha antiga não vale; a nova entra sem pedir segundo fator, e o cadastro recomeça.
    const c = new Cliente(app)
    assert.equal((await c.post('/api/auth/sign-in/email', { email, password: SENHA })).statusCode, 401)
    const entrada = await c.post('/api/auth/sign-in/email', { email, password: NOVA_SENHA })
    assert.equal(entrada.statusCode, 200)
    assert.equal(entrada.json().user.twoFactorEnabled, false)
    assert.equal(entrada.json().twoFactorRedirect, undefined)
    assert.equal((await c.get('/api/interno/eu')).statusCode, 403, 'sem TOTP não abre /interno')
    const h = await c.post('/api/auth/two-factor/enable', { password: NOVA_SENHA })
    const novo = (h.json() as { totpURI: string }).totpURI
    assert.notEqual(novo, totpURI)
    assert.equal((await c.post('/api/auth/two-factor/verify-totp', { code: codigoTotp(novo) })).statusCode, 200)
    assert.equal((await c.get('/api/interno/eu')).statusCode, 200)

    // Auditoria: quem (sistema), o quê e nada de segredo.
    const linhas = await cenario.db.selectFrom('auditoria').selectAll().where('entidadeId', '=', id).where('acao', '=', 'auth.resgate').execute()
    assert.equal(linhas.length, 1)
    assert.equal(linhas[0]!.usuarioId, null)
    assert.deepEqual(linhas[0]!.valorNovo, { origem: 'script_local', totpResetado: true, senhaRedefinida: true })
    const texto = JSON.stringify(linhas)
    for (const segredo of [NOVA_SENHA, SENHA, email, totpURI]) assert.equal(texto.includes(segredo), false)
  })

  it('só o TOTP, ou só a senha', async () => {
    const { id, email } = await cenario.criarUsuario('desenvolvedor')
    const c = new Cliente(app)
    const { totpURI } = await entrarComTotp(c, email)
    const authId = (await cenario.db.selectFrom('usuarios').select('authId').where('id', '=', id).executeTakeFirstOrThrow()).authId!

    await resgatarUsuario(cenario.db, cenario.auth, { email, resetarTotp: false, novaSenha: NOVA_SENHA })
    assert.equal(await contar('auth_dois_fatores', authId), 1, 'o TOTP continua')
    const c2 = new Cliente(app)
    const e = await c2.post('/api/auth/sign-in/email', { email, password: NOVA_SENHA })
    assert.equal(e.json().twoFactorRedirect, true)
    assert.equal((await c2.post('/api/auth/two-factor/verify-totp', { code: codigoTotp(totpURI) })).statusCode, 200)

    await resgatarUsuario(cenario.db, cenario.auth, { email, resetarTotp: true })
    assert.equal(await contar('auth_dois_fatores', authId), 0)
    const c3 = new Cliente(app)
    assert.equal((await c3.post('/api/auth/sign-in/email', { email, password: NOVA_SENHA })).statusCode, 200, 'a senha não mudou')
  })

  it('recusa pedido vazio, senha curta e usuário inexistente, sem repetir o e-mail', async () => {
    const { email } = await cenario.criarUsuario()
    const falha = async (p: Parameters<typeof resgatarUsuario>[2]) => {
      try {
        await resgatarUsuario(cenario.db, cenario.auth, p)
      } catch (e) {
        assert.ok(e instanceof ErroResgate)
        assert.equal(e.message.includes('@'), false)
        return
      }
      assert.fail('deveria recusar')
    }
    await falha({ email, resetarTotp: false })
    await falha({ email, resetarTotp: false, novaSenha: 'curta' })
    await falha({ email: 'ninguem@exemplo.com.br', resetarTotp: true })
  })
})
