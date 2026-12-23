import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { criarApp } from '../src/app.js'

describe('GET /api/saude', () => {
  it('200 com o banco de pé, sem exigir sessão', async () => {
    const app = await criarApp({ bancoOk: async () => true, logLevel: 'silent' })
    const r = await app.inject({ method: 'GET', url: '/api/saude' })
    assert.equal(r.statusCode, 200)
    assert.deepEqual(r.json(), { status: 'ok', banco: 'ok' })
    assert.equal(r.headers['cache-control'], 'no-store')
    await app.close()
  })

  it('503 sem detalhes quando o banco não responde', async () => {
    const app = await criarApp({ bancoOk: async () => false, logLevel: 'silent' })
    const r = await app.inject({ method: 'GET', url: '/api/saude' })
    assert.equal(r.statusCode, 503)
    assert.deepEqual(r.json(), { status: 'erro', banco: 'indisponivel' })
    await app.close()
  })
})

describe('negado por padrão', () => {
  it('rota sem declaração pública responde 401', async () => {
    const app = await criarApp({ bancoOk: async () => true, logLevel: 'silent' })
    app.get('/api/interno/qualquer', async () => ({ segredo: 1 }))
    const r = await app.inject({ method: 'GET', url: '/api/interno/qualquer' })
    assert.equal(r.statusCode, 401)
    assert.equal(r.json().codigo, 'nao_autenticado')
    assert.equal(r.body.includes('segredo'), false)
    await app.close()
  })

  it('rota desconhecida não revela nada (401, não 404 com dicas)', async () => {
    const app = await criarApp({ bancoOk: async () => true, logLevel: 'silent' })
    const r = await app.inject({ method: 'GET', url: '/api/nao-existe' })
    assert.equal(r.statusCode, 401)
    await app.close()
  })
})
