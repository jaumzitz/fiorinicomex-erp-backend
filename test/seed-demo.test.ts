// Dados de demonstração: a carga só roda em desenvolvimento e reproduz o mock
// do front. O teste grava dentro de uma transação e a desfaz no fim.
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { sql } from 'kysely'
import { carregarProcessos } from '../src/api/processos.js'
import { empresas, processos } from '../scripts/demo/dados.js'
import { ErroSeed, exigirAmbienteDeDesenvolvimento, semearDemo } from '../scripts/demo/semear.js'
import { criarCenario, motivoPular } from './auxiliar-auth.js'

describe('trava do ambiente (sem banco)', () => {
  const recusa = (env: NodeJS.ProcessEnv, trecho: RegExp) =>
    assert.throws(() => exigirAmbienteDeDesenvolvimento(env), (e) => e instanceof ErroSeed && trecho.test(e.message))

  it('aceita só o banco local de desenvolvimento', () => {
    exigirAmbienteDeDesenvolvimento({})
    exigirAmbienteDeDesenvolvimento({ NODE_ENV: 'development', DB_HOST: '127.0.0.1', DB_NOME: 'netuno_dev' })
  })

  it('recusa produção, host remoto, banco de teste ou fora do padrão', () => {
    recusa({ NODE_ENV: 'production' }, /production/)
    recusa({ DB_HOST: 'db.exemplo.com.br' }, /não é local/)
    recusa({ DB_NOME: 'netuno_test' }, /mesmo banco/)
    recusa({ DB_NOME: 'netuno_prod' }, /_dev/)
    recusa({ DB_NOME: 'netuno_dev', DB_NOME_TESTE: 'netuno_dev' }, /mesmo banco/)
  })
})

describe('carga dos dados de demonstração (banco de teste)', { skip: motivoPular }, () => {
  const cenario = criarCenario()
  after(async () => {
    await cenario.db.destroy()
  })

  it('reproduz o mock e recusa uma segunda carga', async () => {
    const desfazer = new Error('desfazer')
    await assert.rejects(
      cenario.db.transaction().execute(async (trx) => {
        // Esvazia o que outros testes deixaram (a transação inteira é desfeita no fim).
        await sql`delete from processos`.execute(trx)
        await sql`delete from empresas`.execute(trx)

        const resumo = await semearDemo(trx)
        assert.equal(resumo.empresas, empresas.length)
        assert.equal(resumo.processos, processos.length)

        const banco = await carregarProcessos(trx)
        assert.equal(banco.length, processos.length)
        for (const p of processos) {
          // O mock tem 'PI-0994'; no banco o número é sempre 'PI-{n}' sem zeros à esquerda.
          const numero = `PI-${Number(p.numero.slice(3))}`
          const b = banco.find((x) => x.numero === numero)
          assert.ok(b, numero)
          assert.equal(b.status, p.status)
          assert.equal(b.modal, p.modal)
          assert.deepEqual(
            b.produtos.map((x) => [x.nome, x.quantidade, x.unidadeMedida]),
            p.produtos.map((x) => [x.nome, x.quantidade, x.unidadeMedida]),
          )
          assert.deepEqual(b.numerario, p.numerario)
          assert.deepEqual(
            b.comentarios.map((c) => [c.texto, c.visivelNoPortal, c.estagio, c.ativo]),
            p.comentarios.map((c) => [c.texto, c.visivelNoPortal, c.estagio, c.ativo]),
          )
          assert.equal(b.fornecedoresCotadosIds?.length, p.fornecedoresCotadosIds?.length)
          assert.equal(b.previsaoChegada, p.previsaoChegada)
          assert.equal(b.criadoEm.slice(0, 10), p.criadoEm)
        }

        // O contador segue do maior número do mock.
        const { ultimoNumero } = await trx.selectFrom('piContador').select('ultimoNumero').executeTakeFirstOrThrow()
        assert.equal(ultimoNumero, 1026)
        const novo = await trx
          .insertInto('processos')
          .values({ clienteId: banco[0]!.clienteId, modal: 'aereo' })
          .returning('numero')
          .executeTakeFirstOrThrow()
        assert.equal(novo.numero, 'PI-1027')

        // Itens do numerário ligados ao catálogo pelo nome (IPI está lá).
        const ligados = await sql<{ n: number }>`select count(*)::int as n from numerario_tributos where tributo_catalogo_id is not null`.execute(trx)
        assert.ok(ligados.rows[0]!.n >= 8)

        // Segunda carga: recusada, sem tocar em nada.
        await assert.rejects(
          semearDemo(trx),
          (e) => e instanceof ErroSeed && /só entram num banco vazio/.test(e.message),
        )
        throw desfazer
      }),
      (e) => e === desfazer,
    )
    // Nada ficou.
    const resto = await sql<{ n: number }>`select count(*)::int as n from processos where numero = 'PI-1024'`.execute(cenario.db)
    assert.equal(resto.rows[0]!.n, 0)
  })
})
