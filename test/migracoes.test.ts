// Aplica as migrações num banco vazio (netuno_test) e confere o resultado.
// Pula, avisando, se as senhas não estiverem no .env (banco ainda não
// preparado: scripts/preparar-banco.ps1).
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import pg from 'pg'
import { executarDbmate } from '../src/banco/migracoes.js'
import { nomeDoBanco, senhaConfigurada, urlBanco, type PapelBanco } from '../src/banco/url.js'

const pronto = (['migrador', 'app', 'portal'] as const).every((p) => senhaConfigurada(p))
const motivo = pronto ? false : 'defina as três senhas no .env e rode scripts/preparar-banco.ps1'

const conectar = async (papel: PapelBanco) => {
  const c = new pg.Client({ connectionString: urlBanco({ papel, teste: true }) })
  await c.connect()
  return c
}

const codigoDoErro = async (consulta: Promise<unknown>) => {
  try {
    await consulta
  } catch (e) {
    return (e as { code?: string }).code
  }
  return undefined
}

const PERMISSAO_NEGADA = '42501'

describe('migrações em banco vazio', { skip: motivo }, () => {
  let migrador: pg.Client

  before(async () => {
    const nome = nomeDoBanco({ teste: true })
    // Trava: só apaga um banco cujo nome termina em _test.
    assert.match(nome, /_test$/)
    migrador = await conectar('migrador')
    const atual = await migrador.query('select current_database() as nome')
    assert.equal(atual.rows[0].nome, nome)
    await migrador.query('drop schema if exists portal cascade')
    await migrador.query('drop schema public cascade')
    await migrador.query('create schema public')
  })

  after(async () => {
    await migrador?.end()
  })

  it('aplica tudo do zero', () => {
    const r = executarDbmate('migrate', { teste: true, saida: 'capturar' })
    assert.equal(r.status, 0, r.saida.replace(/postgres:\/\/\S+/g, '[url]'))
  })

  it('cria tabelas, views do portal e dados iniciais', async () => {
    const t = await migrador.query(
      `select count(*)::int as n from information_schema.tables where table_schema = 'public' and table_name in
       ('empresas','processos','pi_contador','auditoria','numerarios','usuarios','link_otp')`,
    )
    assert.equal(t.rows[0].n, 7)
    const v = await migrador.query(`select count(*)::int as n from information_schema.views where table_schema = 'portal'`)
    assert.equal(v.rows[0].n, 8)
    const c = await migrador.query('select (select count(*) from tributos_catalogo)::int as t, (select count(*) from configuracao_seguranca)::int as s, (select count(*) from preferencias_sistema)::int as p, (select ultimo_numero from pi_contador) as u')
    assert.deepEqual(c.rows[0], { t: 6, s: 1, p: 1, u: 0 })
  })

  it('tabelas do Better Auth: netuno_app usa, portal não enxerga', async () => {
    const t = await migrador.query(
      `select count(*)::int as n from information_schema.tables where table_schema = 'public' and table_name in
       ('auth_usuario','auth_sessao','auth_conta','auth_verificacao','auth_dois_fatores')`,
    )
    assert.equal(t.rows[0].n, 5)
    const app = await conectar('app')
    const portal = await conectar('portal')
    try {
      assert.equal((await app.query('select count(*)::int as n from auth_sessao')).rows[0].n, 0)
      assert.equal(await codigoDoErro(portal.query('select * from public.auth_conta')), PERMISSAO_NEGADA)
      assert.equal(await codigoDoErro(app.query('create table intruso2 (id int)')), PERMISSAO_NEGADA)
    } finally {
      await app.end()
      await portal.end()
    }
  })

  it('CNPJ é único no banco, ignorando pontuação e caixa', async () => {
    await migrador.query(`insert into empresas (nome_fantasia, razao_social, cnpj) values ('A', 'A', '11.222.333/0001-81')`)
    const duplicado = (cnpj: string) =>
      codigoDoErro(migrador.query(`insert into empresas (nome_fantasia, razao_social, cnpj) values ('B', 'B', $1)`, [cnpj]))
    assert.equal(await duplicado('11222333000181'), '23505')
    assert.equal(await duplicado('11 222 333/0001-81'), '23505')
    // Sem CNPJ, e CNPJs diferentes, convivem.
    assert.equal(await duplicado('12.ABC.345/01DE-35'), undefined)
    assert.equal(await codigoDoErro(migrador.query(`insert into empresas (nome_fantasia, razao_social) values ('C', 'C'), ('D', 'D')`)), undefined)
  })

  it('caminhos de arquivo só aceitam o formato gerado pelo servidor (sem traversal)', async () => {
    const u = '11111111-1111-4111-8111-111111111111'
    const CHECK = '23514'
    // Tudo numa transação desfeita no fim: o banco fica como estava.
    await migrador.query('begin')
    try {
      let n = 0
      const tentar = async (sql: string, v: unknown[] = []) => {
        const ponto = `p${n++}`
        await migrador.query(`savepoint ${ponto}`)
        const codigo = await codigoDoErro(migrador.query(sql, v))
        await migrador.query(codigo ? `rollback to savepoint ${ponto}` : `release savepoint ${ponto}`)
        return codigo
      }
      assert.equal(await tentar(`update empresa_config set logo_horizontal_caminho = 'empresa/logo-${u}', logo_horizontal_tipo_mime = 'image/png'`), undefined)
      assert.equal(await tentar(`update empresa_config set logo_horizontal_caminho = '../x', logo_horizontal_tipo_mime = 'image/png'`), CHECK)
      assert.equal(await tentar(`update empresa_config set icone_caminho = 'empresa/icone-${u}', icone_tipo_mime = null`), CHECK)
      assert.equal(await tentar(`update empresa_config set icone_caminho = 'empresa/logo-${u}', icone_tipo_mime = 'image/png'`), CHECK)
      await migrador.query(`insert into empresas (nome_fantasia, razao_social) values ('P', 'P')`)
      await migrador.query(`insert into processos (cliente_id, modal) select id, 'maritimo' from empresas where nome_fantasia = 'P'`)
      const p = (await migrador.query('select id from processos order by criado_em desc limit 1')).rows[0].id
      const insere = (caminho: string | null) =>
        tentar(`insert into anexos (processo_id, nome_arquivo, tamanho_bytes, storage_path) values ($1, 'a.pdf', 1, $2)`, [p, caminho])
      assert.equal(await insere(null), undefined)
      assert.equal(await insere(`${u}/${u}`), undefined)
      assert.equal(await insere('../../etc/passwd'), CHECK)
      assert.equal(await insere(`${u}/../${u}`), CHECK)
      assert.equal(await insere(`/${u}/${u}`), CHECK)
    } finally {
      await migrador.query('rollback')
    }
  })

  it('empresa_config nasce com a linha única e o catálogo tem ordem', async () => {
    assert.equal((await migrador.query('select count(*)::int as n from empresa_config')).rows[0].n, 1)
    const o = await migrador.query('select nome from tributos_catalogo order by ordem')
    assert.equal(o.rows[0].nome, 'Frete Internacional e Taxas')
    assert.equal(o.rows[5].nome, 'ICMS')
  })

  it('numera o PI pelo contador, sem saltos e ignorando o que o cliente mandar', async () => {
    const app = await conectar('app')
    try {
      const emp = (await app.query(`select id from empresas limit 1`)).rows[0].id
      const criar = async () =>
        (await app.query(`insert into processos (cliente_id, modal, numero) values ($1, 'maritimo', 'PI-999') returning numero`, [emp]))
          .rows[0].numero
      assert.equal(await criar(), 'PI-1')
      await app.query('begin')
      await criar()
      await app.query('rollback')
      assert.equal(await criar(), 'PI-2')
      const bd = await app.query('select ultimo_numero from pi_contador')
      assert.equal(bd.rows[0].ultimo_numero, 2)
    } finally {
      await app.end()
    }
  })

  it('netuno_app: DML sim, DDL não, auditoria só INSERT e SELECT', async () => {
    const app = await conectar('app')
    try {
      await app.query(`insert into auditoria (acao, entidade) values ('teste.criada', 'teste')`)
      assert.equal((await app.query('select count(*)::int as n from auditoria')).rows[0].n, 1)
      assert.equal(await codigoDoErro(app.query(`update auditoria set acao = 'x'`)), PERMISSAO_NEGADA)
      assert.equal(await codigoDoErro(app.query('delete from auditoria')), PERMISSAO_NEGADA)
      assert.equal(await codigoDoErro(app.query('truncate auditoria')), PERMISSAO_NEGADA)
      assert.equal(await codigoDoErro(app.query('create table intruso (id int)')), PERMISSAO_NEGADA)
      assert.equal(await codigoDoErro(app.query('drop table empresas')), '42501')
      assert.equal(await codigoDoErro(app.query('select * from portal.processos')), PERMISSAO_NEGADA)
    } finally {
      await app.end()
    }
  })

  it('auditoria é append-only até para o dono (trigger)', async () => {
    assert.equal(await codigoDoErro(migrador.query(`update auditoria set acao = 'x'`)), PERMISSAO_NEGADA)
    assert.equal(await codigoDoErro(migrador.query('delete from auditoria')), PERMISSAO_NEGADA)
    assert.equal(await codigoDoErro(migrador.query('truncate auditoria')), PERMISSAO_NEGADA)
  })

  it('netuno_portal_leitura: só lê as views do portal', async () => {
    const portal = await conectar('portal')
    try {
      assert.equal((await portal.query('select count(*)::int as n from portal.processos')).rows[0].n, 2)
      assert.equal(await codigoDoErro(portal.query('select * from public.empresas')), PERMISSAO_NEGADA)
      assert.equal(await codigoDoErro(portal.query('select * from public.usuarios')), PERMISSAO_NEGADA)
      // transação somente leitura (55000) barra antes da checagem de privilégio
      assert.ok(['55000', '25006', PERMISSAO_NEGADA].includes(String(await codigoDoErro(portal.query('delete from portal.processos')))))
      assert.ok(['55000', '25006', PERMISSAO_NEGADA].includes(String(await codigoDoErro(portal.query('create table public.intruso (id int)')))))
    } finally {
      await portal.end()
    }
  })

  it('desfaz e refaz as migrações (down funciona)', async () => {
    for (let i = 0; i < 5; i++) {
      const r = executarDbmate('rollback', { teste: true, saida: 'capturar' })
      assert.equal(r.status, 0, r.saida.replace(/postgres:\/\/\S+/g, '[url]'))
    }
    const sobras = await migrador.query(
      `select table_name from information_schema.tables where table_schema in ('public','portal') and table_name <> 'schema_migrations'`,
    )
    assert.deepEqual(sobras.rows, [])
    const r = executarDbmate('migrate', { teste: true, saida: 'capturar' })
    assert.equal(r.status, 0, r.saida.replace(/postgres:\/\/\S+/g, '[url]'))
  })
})
