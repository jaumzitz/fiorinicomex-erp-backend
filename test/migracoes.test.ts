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
  let ultimoUsado = 0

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
       ('empresas','processos','configuracao_anexos','auditoria','numerarios','usuarios','link_otp')`,
    )
    assert.equal(t.rows[0].n, 7)
    const v = await migrador.query(`select count(*)::int as n from information_schema.views where table_schema = 'portal'`)
    assert.equal(v.rows[0].n, 8)
    const c = await migrador.query('select (select count(*) from tributos_catalogo)::int as t, (select count(*) from configuracao_seguranca)::int as s, (select count(*) from preferencias_sistema)::int as p, (select count(*) from configuracao_anexos)::int as a, (select count(*) from pg_class where relname = ' + "'pi_contador'" + ')::int as c')
    assert.deepEqual(c.rows[0], { t: 6, s: 1, p: 1, a: 1, c: 0 })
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

  it('numera o PI por sequence: crescente, aceita salto após rollback e ignora o número enviado', async () => {
    const app = await conectar('app')
    try {
      const emp = (await app.query(`select id from empresas limit 1`)).rows[0].id
      const criar = async () =>
        (await app.query(`insert into processos (cliente_id, modal, numero) values ($1, 'maritimo', 'PI-999') returning numero`, [emp]))
          .rows[0].numero
      // (um teste anterior já gastou um número numa transação desfeita)
      const primeiro = Number((await criar()).slice(3))
      assert.ok(primeiro >= 1)
      await app.query('begin')
      await criar()
      await app.query('rollback')
      // O número da transação desfeita se perdeu (salto aceito), mas nunca se repete.
      assert.equal(await criar(), `PI-${primeiro + 2}`)
      ultimoUsado = primeiro + 2
      assert.equal((await app.query('select count(*)::int as n from pg_class where relname = $1', ['pi_contador'])).rows[0].n, 0)
    } finally {
      await app.end()
    }
  })

  it('netuno_app só muda a sequence pela função: confere o maior PI, não tem UPDATE direto', async () => {
    const app = await conectar('app')
    const portal = await conectar('portal')
    try {
      const NP001 = 'NP001'
      const NP002 = 'NP002'
      const proximo = async () =>
        (await app.query('select case when is_called then last_value + 1 else last_value end::int as n from pi_numero_seq')).rows[0].n
      assert.equal(await proximo(), ultimoUsado + 1)
      assert.equal(await codigoDoErro(app.query(`select setval('pi_numero_seq', 500)`)), PERMISSAO_NEGADA)
      assert.equal(await codigoDoErro(app.query(`select definir_proximo_numero_pi(${ultimoUsado})`)), NP001, 'igual ao maior PI')
      assert.equal(await codigoDoErro(app.query(`select definir_proximo_numero_pi(1)`)), NP001)
      assert.equal(await codigoDoErro(app.query(`select definir_proximo_numero_pi(0)`)), NP002)
      assert.equal(await codigoDoErro(app.query(`select definir_proximo_numero_pi(1000000000)`)), NP002)
      assert.equal(await proximo(), ultimoUsado + 1, 'recusas não mexem na sequence')
      assert.equal((await app.query('select definir_proximo_numero_pi(1050)::int as antes')).rows[0].antes, ultimoUsado + 1)
      assert.equal(await proximo(), 1050)
      const emp = (await app.query(`select id from empresas limit 1`)).rows[0].id
      const r = await app.query(`insert into processos (cliente_id, modal) values ($1, 'aereo') returning numero`, [emp])
      assert.equal(r.rows[0].numero, 'PI-1050')
      // Para baixo também vale, desde que acima do maior PI (aqui 1050).
      assert.equal(await codigoDoErro(app.query(`select definir_proximo_numero_pi(1050)`)), NP001)
      assert.equal(await codigoDoErro(app.query(`select definir_proximo_numero_pi(1051)`)), undefined)
      // O portal nem enxerga o schema public: 42501 ou função inexistente (42883).
      assert.ok([PERMISSAO_NEGADA, '42883'].includes(String(await codigoDoErro(portal.query(`select definir_proximo_numero_pi(2000)`)))))
    } finally {
      await app.end()
      await portal.end()
    }
  })

  it('desfazer as migrações de auditoria por PI, sequence e anexos restaura o contador no valor certo', async () => {
    for (let i = 0; i < 3; i++) {
      const r = executarDbmate('rollback', { teste: true, saida: 'capturar' })
      assert.equal(r.status, 0, r.saida.replace(/postgres:\/\/\S+/g, '[url]'))
    }
    assert.equal((await migrador.query('select count(*)::int as n from pg_class where relname in ($1, $2)', ['pi_numero_seq', 'configuracao_anexos'])).rows[0].n, 0)
    assert.equal((await migrador.query('select ultimo_numero from pi_contador')).rows[0].ultimo_numero, 1050)
    const app = await conectar('app')
    try {
      const emp = (await app.query(`select id from empresas limit 1`)).rows[0].id
      const r = await app.query(`insert into processos (cliente_id, modal, numero) values ($1, 'aereo', 'PI-7') returning numero`, [emp])
      assert.equal(r.rows[0].numero, 'PI-1051')
    } finally {
      await app.end()
    }
    // Refaz: a sequence continua acima do maior PI e do contador antigo.
    const refeito = executarDbmate('migrate', { teste: true, saida: 'capturar' })
    assert.equal(refeito.status, 0, refeito.saida.replace(/postgres:\/\/\S+/g, '[url]'))
    assert.equal((await migrador.query('select (case when is_called then last_value + 1 else last_value end)::int as n from pi_numero_seq')).rows[0].n, 1052)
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
      const total = (await migrador.query('select count(*)::int as n from processos')).rows[0].n
      assert.equal((await portal.query('select count(*)::int as n from portal.processos')).rows[0].n, total)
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
    for (let i = 0; i < 8; i++) {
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
