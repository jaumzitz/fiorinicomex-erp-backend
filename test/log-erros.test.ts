import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { serializarErro } from '../src/app.js'

describe('serializador de erro do log', () => {
  it('não leva message, detail nem where (dados do usuário)', () => {
    const erro = Object.assign(new Error('duplicate key value violates unique constraint "empresas_cnpj_key"'), {
      code: '23505',
      constraint: 'empresas_cnpj_key',
      table: 'empresas',
      detail: 'Key (cnpj)=(12345678000190) already exists.',
      where: 'valor-secreto@exemplo.com',
    })
    const saida = serializarErro(erro)
    const texto = JSON.stringify(saida)
    assert.equal(saida.codigo, '23505')
    assert.equal(saida.restricao, 'empresas_cnpj_key')
    assert.equal(saida.tabela, 'empresas')
    assert.ok(!texto.includes('12345678000190'), 'sem o valor do detail')
    assert.ok(!texto.includes('valor-secreto'), 'sem o where')
    assert.ok(!texto.includes('duplicate key'), 'sem a mensagem nem a primeira linha da pilha')
    assert.equal(saida.message, '[omitida]')
  })

  it('aceita valor que não é erro', () => {
    assert.equal(serializarErro('texto com dado').type, 'string')
    assert.ok(!JSON.stringify(serializarErro('texto com dado')).includes('texto com dado'))
    assert.equal(serializarErro(null).type, 'object')
  })
})
