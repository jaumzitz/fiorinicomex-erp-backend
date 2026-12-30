// Rotas /api/interno contra o banco de teste, com sessão real (login + TOTP).
// Cada teste cria os próprios dados (o banco é compartilhado e os testes não
// assumem que ele está vazio).
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { cnpjValido } from '../src/api/validacao.js'
import { hoje } from '../src/dominio.js'
import { Cliente, ORIGEM, SENHA, criarCenario, entrarComTotp, motivoPular } from './auxiliar-auth.js'

const BASE = '/api/interno'

type Metodo = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** CNPJ válido com os 12 primeiros caracteres dados (ou sorteados). */
function cnpjDe(base = String(Math.floor(Math.random() * 1e12)).padStart(12, '0')): string {
  const digito = (b: string) => {
    let soma = 0
    for (let i = 0; i < b.length; i++) soma += (b.charCodeAt(b.length - 1 - i) - 48) * (2 + (i % 8))
    const r = soma % 11
    return r < 2 ? 0 : 11 - r
  }
  const d1 = digito(base)
  const cnpj = `${base}${d1}${digito(base + d1)}`
  assert.ok(cnpjValido(cnpj))
  return cnpj
}

const sufixo = () => randomBytes(4).toString('hex')

describe('API interna (banco de teste)', { skip: motivoPular }, () => {
  const cenario = criarCenario()
  let app: FastifyInstance
  let admin: Cliente
  let adminId: string
  let dev: Cliente
  let devId: string

  const chamar = async (c: Cliente, metodo: Metodo, url: string, corpo?: unknown) => {
    const r = await c.requisitar(metodo, `${BASE}${url}`, corpo)
    return { status: r.statusCode, corpo: r.body ? (r.json() as any) : undefined } // eslint-disable-line @typescript-eslint/no-explicit-any
  }

  /** Chamada que precisa dar certo; devolve o corpo. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async function ok<T = any>(metodo: Metodo, url: string, corpo?: unknown, status = 200, c: Cliente = admin): Promise<T> {
    const r = await chamar(c, metodo, url, corpo)
    assert.equal(r.status, status, `${metodo} ${url}: ${JSON.stringify(r.corpo)}`)
    return r.corpo as T
  }

  /** Chamada que precisa ser recusada com este status e código (e campo, se dado). */
  async function recusa(metodo: Metodo, url: string, corpo: unknown, status: number, codigo: string, campo?: string, c: Cliente = admin) {
    const r = await chamar(c, metodo, url, corpo)
    const contexto = `${metodo} ${url} ${JSON.stringify(corpo)}: ${JSON.stringify(r.corpo)}`
    assert.equal(r.status, status, contexto)
    assert.equal(r.corpo.codigo, codigo, contexto)
    if (campo) assert.ok((r.corpo.campos ?? []).some((x: { campo: string }) => x.campo === campo), contexto)
    return r.corpo
  }

  const empresa = (nome: string, tipo: string, extra: object = {}) =>
    ok(
      'POST',
      '/empresas',
      { nomeFantasia: nome, razaoSocial: nome, tiposRelacionamento: [tipo], estrangeira: false, ...extra },
      201,
    )

  const auditadas = (acao: string, entidadeId?: string) =>
    cenario.db
      .selectFrom('auditoria')
      .selectAll()
      .where('acao', '=', acao)
      .$if(entidadeId !== undefined, (q) => q.where('entidadeId', '=', entidadeId!))
      .orderBy('criadoEm')
      .execute()

  let clienteId: string
  let exportadorId: string
  let freteA: string
  let freteB: string

  before(async () => {
    app = await cenario.app()
    const a = await cenario.criarUsuario('admin')
    adminId = a.id
    admin = new Cliente(app)
    await entrarComTotp(admin, a.email)
    const d = await cenario.criarUsuario('desenvolvedor')
    devId = d.id
    dev = new Cliente(app)
    await entrarComTotp(dev, d.email)

    clienteId = (await empresa('Cliente A', 'cliente')).id
    exportadorId = (await empresa('Exportador', 'exportador', { estrangeira: true, taxId: 'TX-1', pais: 'China' })).id
    freteA = (await empresa('Frete A', 'fornecedor_frete')).id
    freteB = (await empresa('Frete B', 'fornecedor_frete')).id
  })
  after(async () => {
    await app.close()
    await cenario.db.destroy()
  })

  describe('barreiras', () => {
    const rotas: [Metodo, string][] = [
      ['GET', '/processos'],
      ['GET', '/processos/00000000-0000-4000-8000-000000000000'],
      ['POST', '/processos'],
      ['PATCH', '/processos/00000000-0000-4000-8000-000000000000'],
      ['POST', '/processos/00000000-0000-4000-8000-000000000000/status'],
      ['POST', '/processos/00000000-0000-4000-8000-000000000000/produtos'],
      ['PUT', '/processos/00000000-0000-4000-8000-000000000000/numerario'],
      ['POST', '/processos/00000000-0000-4000-8000-000000000000/numerario/liberar'],
      ['POST', '/processos/00000000-0000-4000-8000-000000000000/comentarios'],
      ['GET', '/processos/00000000-0000-4000-8000-000000000000/auditoria'],
      ['GET', '/empresas'],
      ['POST', '/empresas'],
      ['POST', '/empresas/00000000-0000-4000-8000-000000000000/inativar'],
      ['GET', '/tributos-catalogo'],
      ['POST', '/tributos-catalogo'],
      ['GET', '/usuarios'],
      ['POST', '/usuarios'],
      ['POST', '/usuarios/00000000-0000-4000-8000-000000000000/inativar'],
      ['GET', '/preferencias'],
      ['PATCH', '/preferencias'],
      ['PUT', '/preferencias'],
      ['GET', '/empresa-config'],
      ['PATCH', '/empresa-config'],
      ['GET', '/configuracao-seguranca'],
      ['PATCH', '/configuracao-seguranca'],
      ['POST', '/configuracao-seguranca/restaurar-padrao'],
    ]

    it('sem sessão: 401 em toda rota', async () => {
      const anonimo = new Cliente(app)
      for (const [metodo, url] of rotas) {
        const r = await chamar(anonimo, metodo, url, metodo === 'GET' ? undefined : {})
        assert.equal(r.status, 401, `${metodo} ${url}`)
        assert.equal(r.corpo.codigo, 'nao_autenticado')
      }
    })

    it('sessão sem TOTP concluído: 403 totp_pendente em toda rota', async () => {
      const { email } = await cenario.criarUsuario()
      const parcial = new Cliente(app)
      assert.equal((await parcial.post('/api/auth/sign-in/email', { email, password: SENHA })).statusCode, 200)
      for (const [metodo, url] of rotas) {
        const r = await chamar(parcial, metodo, url, metodo === 'GET' ? undefined : {})
        assert.equal(r.status, 403, `${metodo} ${url}`)
        assert.equal(r.corpo.codigo, 'totp_pendente')
      }
    })

    it('escrita com Origin errado ou ausente: 403 e nada gravado', async () => {
      const antes = (await ok<unknown[]>('GET', '/empresas')).length
      for (const origem of ['https://malicioso.example', null]) {
        const r = await admin.requisitar(
          'POST',
          `${BASE}/empresas`,
          { nomeFantasia: 'X', razaoSocial: 'X', tiposRelacionamento: ['cliente'], estrangeira: false },
          { origem },
        )
        assert.equal(r.statusCode, 403)
        assert.equal(r.json().codigo, 'origem_invalida')
      }
      assert.equal((await ok<unknown[]>('GET', '/empresas')).length, antes)
    })

    it('identificador inválido na rota: 400; inexistente: 404', async () => {
      await recusa('GET', '/processos/nao-e-uuid', undefined, 400, 'requisicao_invalida')
      await recusa('GET', '/processos/00000000-0000-4000-8000-000000000000', undefined, 404, 'nao_encontrado')
      await recusa('GET', '/empresas/00000000-0000-4000-8000-000000000000', undefined, 404, 'nao_encontrado')
      await recusa('DELETE', '/processos', undefined, 404, 'nao_encontrado')
    })

    it('JSON quebrado: 400 sem eco do corpo', async () => {
      const r = await admin.requisitar('POST', `${BASE}/processos`, undefined)
      // Sem corpo algum é validação (clienteId obrigatório), não erro de JSON.
      assert.equal(r.statusCode, 422)
      const mal = await app.inject({
        method: 'POST',
        url: `${BASE}/processos`,
        headers: {
          origin: ORIGEM,
          'content-type': 'application/json',
          cookie: [...admin.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        },
        payload: '{"clienteId": "segredo',
        remoteAddress: admin.ip,
      })
      assert.equal(mal.statusCode, 400)
      assert.equal(mal.body.includes('segredo'), false)
    })
  })

  describe('processos', () => {
    let pi: string
    let numeroCriado: string

    it('cria com número do servidor, ISO e sem campos vazios', async () => {
      const antes = (await ok('GET', '/preferencias')).proximoNumeroPi as number
      const criado = await ok('POST', '/processos', { clienteId, modal: 'maritimo' }, 201)
      pi = criado.id
      numeroCriado = criado.numero
      assert.equal(criado.numero, `PI-${antes}`)
      assert.match(criado.criadoEm, /^\d{4}-\d\d-\d\dT.*Z$/)
      assert.deepEqual(Object.keys(criado).sort(), [
        'anexos',
        'atualizadoEm',
        'clienteId',
        'comentarios',
        'criadoEm',
        'id',
        'modal',
        'numero',
        'produtos',
        'status',
      ])
      assert.equal(criado.status, 'aberto')
      assert.equal((await ok('GET', `/processos/${pi}`)).numero, numeroCriado)
      assert.ok((await ok<{ id: string }[]>('GET', '/processos')).some((p) => p.id === pi))
      const [registro] = await auditadas('processo.criado', pi)
      assert.equal(registro!.usuarioId, adminId)
      assert.equal(registro!.grupo, 'admin')
      assert.equal(await ok('GET', '/preferencias').then((p) => p.proximoNumeroPi), antes + 1)
    })

    it('recusa criação inválida sem gastar número', async () => {
      const antes = (await ok('GET', '/preferencias')).proximoNumeroPi
      await recusa('POST', '/processos', { clienteId: freteA, modal: 'aereo' }, 422, 'validacao', 'clienteId')
      await recusa('POST', '/processos', { clienteId, modal: 'navio' }, 422, 'validacao', 'modal')
      await recusa('POST', '/processos', { clienteId, modal: 'aereo', numero: 'PI-9' }, 422, 'validacao', 'numero')
      await recusa('POST', '/processos', { clienteId, modal: 'aereo', id: crypto.randomUUID() }, 422, 'validacao', 'id')
      await recusa('POST', '/processos', { clienteId: 'x', modal: 'aereo' }, 422, 'validacao', 'clienteId')
      await recusa('POST', '/processos', {}, 422, 'validacao', 'clienteId')
      assert.equal((await ok('GET', '/preferencias')).proximoNumeroPi, antes)
    })

    it('PATCH: grava, preserva o que não veio e limpa com null', async () => {
      const preenchido = await ok('PATCH', `/processos/${pi}`, {
        exportadorId,
        referenciaCliente: ' OC-1 ',
        licencaImportacao: false,
        tipoCarga: 'FCL',
        previsaoEmbarque: '2028-02-29',
        numeroDi: 'DI-1',
        canalParametrizacao: 'verde',
      })
      assert.equal(preenchido.referenciaCliente, 'OC-1')
      assert.equal(preenchido.licencaImportacao, false)
      assert.equal(preenchido.previsaoEmbarque, '2028-02-29')
      assert.equal(preenchido.exportadorId, exportadorId)

      const depois = await ok('PATCH', `/processos/${pi}`, { navio: 'MSC', numeroDi: null })
      assert.equal(depois.referenciaCliente, 'OC-1')
      assert.equal(depois.navio, 'MSC')
      assert.ok(!('numeroDi' in depois))

      const limpo = await ok('PATCH', `/processos/${pi}`, {
        exportadorId: null,
        referenciaCliente: '',
        licencaImportacao: null,
        tipoCarga: null,
        previsaoEmbarque: null,
        canalParametrizacao: null,
        navio: null,
      })
      for (const campo of ['exportadorId', 'referenciaCliente', 'licencaImportacao', 'tipoCarga', 'previsaoEmbarque', 'canalParametrizacao', 'navio']) {
        assert.ok(!(campo in limpo), campo)
      }
      assert.ok(Date.parse(limpo.atualizadoEm) >= Date.parse(preenchido.atualizadoEm))
      // numeroDi mudou duas vezes (gravou e limpou): as duas entram na auditoria.
      const reg = await auditadas('processo.atualizado', pi)
      assert.equal(reg.length, 2)
      assert.deepEqual((reg[1]!.valorAnterior!), { numeroDi: 'DI-1' })
      assert.deepEqual((reg[1]!.valorNovo!), { numeroDi: null })
    })

    it('PATCH recusa campo fora da lista, data inexistente e empresa errada', async () => {
      const url = `/processos/${pi}`
      for (const corpo of [
        { status: 'cancelado' },
        { clienteId },
        { numero: 'PI-99' },
        { criadoEm: '2020-01-01' },
        { id: crypto.randomUUID() },
        { linkTokenVersion: 5 },
        { produtos: [] },
      ]) {
        const r = await recusa('PATCH', url, corpo, 422, 'validacao', Object.keys(corpo)[0])
        assert.equal(r.campos[0].motivo, 'campo_nao_permitido')
      }
      await recusa('PATCH', url, { dataCi: '2027-02-29' }, 422, 'validacao', 'dataCi')
      await recusa('PATCH', url, { dataCi: '29/12/2026' }, 422, 'validacao', 'dataCi')
      await recusa('PATCH', url, { modal: null }, 422, 'validacao', 'modal')
      await recusa('PATCH', url, { exportadorId: clienteId }, 422, 'validacao', 'exportadorId')
      await recusa('PATCH', url, { navio: 5 }, 422, 'validacao', 'navio')
      await recusa('PATCH', '/processos/00000000-0000-4000-8000-000000000000', { navio: 'X' }, 404, 'nao_encontrado')
    })

    it('cotações e fornecedor aceito', async () => {
      const url = `/processos/${pi}`
      let atual = await ok('PATCH', url, { fornecedoresCotadosIds: [freteA] })
      atual = await ok('PATCH', url, { fornecedoresCotadosIds: [freteB, freteA], fornecedorFreteId: freteB })
      assert.deepEqual(atual.fornecedoresCotadosIds, [freteB, freteA], 'a ordem enviada é preservada')
      assert.equal(atual.fornecedorFreteId, freteB)

      await recusa('PATCH', url, { fornecedoresCotadosIds: [exportadorId] }, 422, 'validacao', 'fornecedoresCotadosIds')
      // Tirar a cotação do aceito o desfaz.
      atual = await ok('PATCH', url, { fornecedoresCotadosIds: [freteA] })
      assert.ok(!('fornecedorFreteId' in atual))
      await recusa('PATCH', url, { fornecedorFreteId: freteB }, 422, 'validacao', 'fornecedorFreteId')
      atual = await ok('PATCH', url, { fornecedoresCotadosIds: [] })
      assert.ok(!('fornecedoresCotadosIds' in atual))
    })

    it('status', async () => {
      const atual = await ok('POST', `/processos/${pi}/status`, { status: 'em_transito' })
      assert.equal(atual.status, 'em_transito')
      await recusa('POST', `/processos/${pi}/status`, { status: 'x' }, 422, 'validacao', 'status')
      await recusa('POST', `/processos/${pi}/status`, { status: 'aberto', extra: 1 }, 422, 'validacao', 'extra')
      const [registro] = await auditadas('processo.status_alterado', pi)
      assert.deepEqual(registro!.valorAnterior, { status: 'aberto' })
      await ok('POST', `/processos/${pi}/status`, { status: 'aberto' })
    })

    it('produtos: linha em branco, quantidade com 3 casas e exclusão real', async () => {
      const url = `/processos/${pi}/produtos`
      let atual = await ok('POST', url, { nome: '', quantidade: 1, unidadeMedida: 'unidade' }, 201)
      const produtoId = atual.produtos[0].id
      atual = await ok('PATCH', `${url}/${produtoId}`, { nome: 'Argamassa', quantidade: 1234.567, unidadeMedida: 'kg' })
      assert.deepEqual(atual.produtos, [{ id: produtoId, nome: 'Argamassa', quantidade: 1234.567, unidadeMedida: 'kg' }])
      await recusa('PATCH', `${url}/${produtoId}`, { quantidade: -1 }, 422, 'validacao', 'quantidade')
      await recusa('PATCH', `${url}/${produtoId}`, { quantidade: '1' }, 422, 'validacao', 'quantidade')
      await recusa('PATCH', `${url}/${produtoId}`, { unidadeMedida: 'sacos' }, 422, 'validacao', 'unidadeMedida')
      await recusa('PATCH', `${url}/${produtoId}`, { id: produtoId }, 422, 'validacao', 'id')
      // Ordem de criação preservada.
      atual = await ok('POST', url, { nome: 'B', quantidade: 2, unidadeMedida: 'caixa' }, 201)
      atual = await ok('POST', url, { nome: 'C', quantidade: 3, unidadeMedida: 'litro' }, 201)
      atual = await ok('PATCH', `${url}/${produtoId}`, { nome: 'A' })
      assert.deepEqual(atual.produtos.map((p: { nome: string }) => p.nome), ['A', 'B', 'C'])
      atual = await ok('DELETE', `${url}/${produtoId}`)
      assert.deepEqual(atual.produtos.map((p: { nome: string }) => p.nome), ['B', 'C'])
      await recusa('DELETE', `${url}/${produtoId}`, undefined, 404, 'nao_encontrado')
      // Produto de outro PI não é alcançado por este.
      const outro = await ok('POST', '/processos', { clienteId, modal: 'aereo' }, 201)
      await recusa('DELETE', `/processos/${outro.id}/produtos/${atual.produtos[0].id}`, undefined, 404, 'nao_encontrado')
    })

    it('comentários: autor da sessão, soft delete e auditoria da visibilidade', async () => {
      const url = `/processos/${pi}/comentarios`
      let atual = await ok('POST', url, { texto: 'Olá mundo secreto', estagio: 'em_transito' }, 201)
      const [comentario] = atual.comentarios
      assert.deepEqual(Object.keys(comentario).sort(), ['ativo', 'autor', 'criadoEm', 'estagio', 'id', 'texto', 'usuarioId', 'visivelNoPortal'])
      assert.equal(comentario.usuarioId, adminId)
      assert.equal(comentario.autor, 'Pessoa de Teste')
      assert.equal(comentario.visivelNoPortal, false)
      assert.equal(comentario.ativo, true)
      await recusa('POST', url, { texto: '  ' }, 422, 'validacao', 'texto')
      await recusa('POST', url, { texto: 'x', autor: 'Outro' }, 422, 'validacao', 'autor')
      await recusa('POST', url, { texto: 'x', usuarioId: adminId }, 422, 'validacao', 'usuarioId')
      await recusa('POST', url, { texto: 'x', estagio: 'inexistente' }, 422, 'validacao', 'estagio')

      atual = await ok('PATCH', `${url}/${comentario.id}`, { visivelNoPortal: true })
      assert.equal(atual.comentarios[0].visivelNoPortal, true)
      assert.equal((await auditadas('comentario.visibilidade_alterada', comentario.id)).length, 1)
      // O texto do comentário nunca vai para a auditoria.
      const linhas = await cenario.db.selectFrom('auditoria').selectAll().where('entidadeId', '=', comentario.id).execute()
      assert.equal(JSON.stringify(linhas).includes('secreto'), false)

      // Outro usuário interno edita e inativa (decisão do contrato: qualquer um).
      atual = await ok('PATCH', `${url}/${comentario.id}`, { texto: 'Editado' }, 200, dev)
      assert.equal(atual.comentarios[0].texto, 'Editado')
      assert.equal(atual.comentarios[0].autor, 'Pessoa de Teste')
      atual = await ok('DELETE', `${url}/${comentario.id}`)
      assert.equal(atual.comentarios[0].ativo, false)
      await recusa('PATCH', `${url}/${comentario.id}`, { texto: 'y' }, 404, 'nao_encontrado')
      await recusa('DELETE', `${url}/${comentario.id}`, undefined, 404, 'nao_encontrado')
      // Com visibilidade já na criação, a auditoria também registra.
      const criado = await ok('POST', url, { texto: 'Pública', visivelNoPortal: true }, 201)
      const id = criado.comentarios.at(-1).id
      assert.equal((await auditadas('comentario.visibilidade_alterada', id)).length, 1)
    })

    it('numerário: rascunho, liberação, pagamento e envio', async () => {
      const url = `/processos/${pi}/numerario`
      const rascunho = {
        invoice: '9000',
        cotacaoMoeda: 5.1634,
        tributos: [
          { descricao: 'ICMS', valor: 21500.29 },
          { descricao: '', valor: 0.1 },
          { descricao: 'Avulso', valor: 0.2 },
        ],
      }
      await recusa('POST', `${url}/liberar`, {}, 404, 'nao_encontrado')
      let atual = await ok('PUT', url, rascunho, 201)
      assert.deepEqual(atual.numerario, { ...rascunho, status: 'nao_liberado' })
      await recusa('PUT', url, { ...rascunho, status: 'pago' }, 422, 'validacao', 'status')
      await recusa('PUT', url, { invoice: '', cotacaoMoeda: 0, tributos: [{ descricao: 'x', valor: -1 }] }, 422, 'validacao', 'tributos.0.valor')
      await recusa('PUT', url, { invoice: '', cotacaoMoeda: '5', tributos: [] }, 422, 'validacao', 'cotacaoMoeda')
      await recusa('PUT', url, { invoice: '', cotacaoMoeda: 0, tributos: [{ descricao: 'x', valor: 1e15 }] }, 422, 'validacao', 'tributos.0.valor')
      await recusa('POST', `${url}/registrar-pagamento`, {}, 409, 'transicao_invalida')
      await recusa('POST', `${url}/enviar`, {}, 409, 'transicao_invalida')
      atual = await ok('PUT', url, { ...rascunho, tributos: rascunho.tributos.slice(0, 2) })
      assert.equal(atual.numerario.tributos.length, 2)
      assert.deepEqual(atual.numerario.tributos.map((t: { valor: number }) => t.valor), [21500.29, 0.1], 'sem erro de ponto flutuante')

      atual = await ok('POST', `${url}/liberar`, {})
      assert.equal(atual.numerario.status, 'liberado')
      await recusa('PUT', url, rascunho, 409, 'transicao_invalida')
      await recusa('DELETE', url, undefined, 409, 'transicao_invalida')
      await recusa('POST', `${url}/liberar`, {}, 409, 'transicao_invalida')
      atual = await ok('POST', `${url}/desfazer-liberacao`, {})
      assert.equal(atual.numerario.status, 'nao_liberado')
      atual = await ok('DELETE', url)
      assert.ok(!('numerario' in atual))

      await ok('PUT', url, rascunho, 201)
      await ok('POST', `${url}/liberar`, {})
      atual = await ok('POST', `${url}/enviar`, {})
      assert.equal(atual.numerarioEnviadoEm, hoje())
      atual = await ok('POST', `${url}/registrar-pagamento`, {})
      assert.equal(atual.numerario.status, 'pago')
      assert.equal(atual.numerarioPagoEm, hoje())
      await recusa('POST', `${url}/desfazer-liberacao`, {}, 409, 'transicao_invalida')
      await recusa('POST', `${url}/registrar-pagamento`, { extra: 1 }, 422, 'validacao', 'extra')
      // As datas continuam editáveis pelo PATCH.
      atual = await ok('PATCH', `/processos/${pi}`, { numerarioPagoEm: '2026-01-02', numerarioEnviadoEm: null })
      assert.equal(atual.numerarioPagoEm, '2026-01-02')
      assert.ok(!('numerarioEnviadoEm' in atual))
      assert.equal((await auditadas('numerario.excluido', pi)).length, 1)
      for (const acao of ['numerario.gravado', 'numerario.liberado', 'numerario.liberacao_desfeita', 'numerario.pago', 'numerario.enviado']) {
        assert.ok((await auditadas(acao, pi)).length >= 1, acao)
      }
    })

    it('registrar-pagamento aceita a data e liga o item ao catálogo pelo nome', async () => {
      const novo = await ok('POST', '/processos', { clienteId, modal: 'aereo' }, 201)
      const url = `/processos/${novo.id}/numerario`
      await ok('PUT', url, { invoice: 'x', cotacaoMoeda: 1, tributos: [{ descricao: 'icms', valor: 1 }] }, 201)
      const ligado = await cenario.db
        .selectFrom('numerarioTributos as t')
        .innerJoin('numerarios as n', 'n.id', 't.numerarioId')
        .select('t.tributoCatalogoId')
        .where('n.processoId', '=', novo.id)
        .executeTakeFirstOrThrow()
      assert.ok(ligado.tributoCatalogoId, 'ICMS do catálogo, sem diferenciar maiúsculas')
      await ok('POST', `${url}/liberar`, {})
      const pago = await ok('POST', `${url}/registrar-pagamento`, { numerarioPagoEm: '2026-03-04' })
      assert.equal(pago.numerarioPagoEm, '2026-03-04')
    })

    it('criações simultâneas recebem números diferentes e crescentes (sequence: saltos possíveis, repetição nunca)', async () => {
      const { proximoNumeroPi } = await ok('GET', '/preferencias')
      const criados = await Promise.all(Array.from({ length: 8 }, () => ok('POST', '/processos', { clienteId, modal: 'aereo' }, 201)))
      const numeros = criados.map((p) => Number(p.numero.slice(3))).sort((a, b) => a - b)
      assert.equal(new Set(numeros).size, 8)
      assert.ok(numeros[0]! >= proximoNumeroPi)
      assert.deepEqual(numeros, Array.from({ length: 8 }, (_, i) => proximoNumeroPi + i), 'sem falhas no caminho, não há saltos')
    })

    it('lista do mais novo para o mais antigo', async () => {
      const lista = await ok<{ numero: string }[]>('GET', '/processos')
      const numeros = lista.map((p) => Number(p.numero.slice(3)))
      assert.deepEqual(numeros, [...numeros].sort((a, b) => b - a))
    })
  })

  describe('empresas e contatos', () => {
    it('cria, edita, limpa e inativa', async () => {
      const criada = await empresa('Nova', 'cliente', { cnpj: cnpjDe(), site: '' })
      assert.ok(!('site' in criada))
      assert.equal(criada.ativo, true)
      const url = `/empresas/${criada.id}`
      let atual = await ok('PATCH', url, { tiposRelacionamento: ['recinto', 'cliente'], telefone: '(11) 1', email: 'a@b.com' })
      assert.deepEqual(atual.tiposRelacionamento, ['cliente', 'recinto'])
      atual = await ok('PATCH', url, { telefone: null, email: '' })
      assert.ok(!('telefone' in atual) && !('email' in atual))
      assert.equal(atual.cnpj, criada.cnpj)
      assert.deepEqual((await ok('PATCH', url, { tiposRelacionamento: [] })).tiposRelacionamento, [])
      assert.equal((await ok('POST', `${url}/inativar`, {})).ativo, false)
      await recusa('POST', '/processos', { clienteId: criada.id, modal: 'aereo' }, 422, 'validacao', 'clienteId')
      assert.equal((await ok('POST', `${url}/reativar`, {})).ativo, true)
      assert.equal((await ok('GET', url)).id, criada.id)
      assert.equal((await ok('GET', '/empresas'))[0].id, criada.id)
      const acoes = (await auditadas('empresa.atualizada', criada.id)).length
      assert.equal(acoes, 2, 'papéis marcados (2) e desmarcados (1) entram na auditoria; telefone e e-mail, não')
      assert.equal((await auditadas('empresa.inativada', criada.id)).length, 1)
      assert.equal((await auditadas('empresa.reativada', criada.id)).length, 1)
    })

    it('estrangeira com taxId e país; troca de brasileira para estrangeira', async () => {
      const e = await empresa('Foreign', 'exportador', { estrangeira: true, taxId: 'EIN-1', pais: 'EUA' })
      assert.equal(e.taxId, 'EIN-1')
      const b = await empresa('Misto', 'cliente', { cnpj: cnpjDe() })
      const t = await ok('PATCH', `/empresas/${b.id}`, { estrangeira: true, taxId: 'X', pais: 'AR' })
      assert.equal(t.estrangeira, true)
      assert.ok(t.cnpj, 'o CNPJ antigo não é apagado à força')
    })

    it('recusa CNPJ repetido ou inválido, campo obrigatório vazio e campo de servidor', async () => {
      const cnpj = cnpjDe()
      const existente = await empresa('Dona do CNPJ', 'cliente', { cnpj })
      const base = { nomeFantasia: 'X', razaoSocial: 'X', tiposRelacionamento: ['cliente'], estrangeira: false }
      const formatado = `${cnpj.slice(0, 2)}.${cnpj.slice(2, 5)}.${cnpj.slice(5, 8)}/${cnpj.slice(8, 12)}-${cnpj.slice(12)}`
      await recusa('POST', '/empresas', { ...base, cnpj }, 409, 'cnpj_duplicado')
      await recusa('POST', '/empresas', { ...base, cnpj: formatado }, 409, 'cnpj_duplicado')
      await recusa('POST', '/empresas', { ...base, cnpj: cnpj.slice(0, 13) + (cnpj.endsWith('0') ? '1' : '0') }, 422, 'validacao', 'cnpj')
      await recusa('POST', '/empresas', { ...base, tiposRelacionamento: [] }, 422, 'validacao', 'tiposRelacionamento')
      await recusa('POST', '/empresas', { ...base, ativo: false }, 422, 'validacao', 'ativo')
      await recusa('POST', '/empresas', { ...base, id: crypto.randomUUID() }, 422, 'validacao', 'id')
      await recusa('PATCH', `/empresas/${existente.id}`, { nomeFantasia: '' }, 422, 'validacao', 'nomeFantasia')
      await recusa('PATCH', `/empresas/${existente.id}`, { email: 'sem-arroba' }, 422, 'validacao', 'email')
      await recusa('PATCH', `/empresas/${existente.id}`, { ativo: false }, 422, 'validacao', 'ativo')
      await recusa('PATCH', `/empresas/${existente.id}`, { contatos: [] }, 422, 'validacao', 'contatos')
      // Inativa continua dona do CNPJ.
      await ok('POST', `/empresas/${existente.id}/inativar`, {})
      await recusa('POST', '/empresas', { ...base, cnpj }, 409, 'cnpj_duplicado')
      // O mesmo CNPJ na própria empresa não é duplicado.
      await ok('PATCH', `/empresas/${existente.id}`, { cnpj: formatado })
      // PATCH para o CNPJ de outra.
      const outra = await empresa('Outra', 'cliente')
      await recusa('PATCH', `/empresas/${outra.id}`, { cnpj }, 409, 'cnpj_duplicado')
      // CNPJ alfanumérico (2026).
      await ok('PATCH', `/empresas/${outra.id}`, { cnpj: cnpjDe('AB' + String(Math.floor(Math.random() * 1e10)).padStart(10, '0')) })
    })

    it('criação com contatos: falha no meio desfaz tudo', async () => {
      const antes = (await ok<unknown[]>('GET', '/empresas')).length
      await recusa(
        'POST',
        '/empresas',
        {
          nomeFantasia: 'Meio',
          razaoSocial: 'Meio',
          tiposRelacionamento: ['cliente'],
          estrangeira: false,
          contatos: [{ nome: 'ok' }, { nome: 'ruim', email: 'x' }],
        },
        422,
        'validacao',
        'email',
      )
      assert.equal((await ok<unknown[]>('GET', '/empresas')).length, antes)
      const com = await empresa('Com contatos', 'cliente', { contatos: [{ nome: 'Um' }, { nome: 'Dois', email: 'dois@x.com' }] })
      assert.deepEqual(com.contatos.map((c: { nome: string }) => c.nome), ['Um', 'Dois'])
    })

    it('contatos', async () => {
      const url = `/empresas/${clienteId}/contatos`
      let atual = await ok('POST', url, {}, 201)
      const contatoId = atual.contatos.at(-1).id
      assert.deepEqual(atual.contatos.at(-1), { id: contatoId, nome: '', ativo: true })
      atual = await ok('PATCH', `${url}/${contatoId}`, { nome: 'Ana', telefone: '1', email: 'ana@x.com' })
      atual = await ok('PATCH', `${url}/${contatoId}`, { telefone: null })
      assert.deepEqual(atual.contatos.at(-1), { id: contatoId, nome: 'Ana', email: 'ana@x.com', ativo: true })
      await recusa('PATCH', `${url}/${contatoId}`, { email: 'ruim' }, 422, 'validacao', 'email')
      await recusa('PATCH', `${url}/${contatoId}`, { ativo: false }, 422, 'validacao', 'ativo')
      assert.equal((await ok('POST', `${url}/${contatoId}/inativar`, {})).contatos.at(-1).ativo, false)
      assert.equal((await ok('POST', `${url}/${contatoId}/reativar`, {})).contatos.at(-1).ativo, true)
      await recusa('PATCH', `/empresas/${freteA}/contatos/${contatoId}`, { nome: 'x' }, 404, 'nao_encontrado')
      await recusa('POST', `/empresas/${freteA}/contatos/${contatoId}/inativar`, {}, 404, 'nao_encontrado')
      // E-mail e telefone de contato (dado pessoal) não vão para a auditoria.
      const linhas = await cenario.db.selectFrom('auditoria').selectAll().execute()
      assert.equal(JSON.stringify(linhas).includes('ana@x.com'), false)
    })
  })

  describe('catálogo de tributos', () => {
    it('cria, marca padrão, inativa e reativa pelo mesmo nome', async () => {
      const nome = `Anuência ${sufixo()}`
      const novo = await ok('POST', '/tributos-catalogo', { nome }, 201)
      assert.deepEqual(novo, { id: novo.id, nome, ativo: true, padrao: false })
      const url = `/tributos-catalogo/${novo.id}`
      assert.equal((await ok('PATCH', url, { padrao: true })).padrao, true)
      assert.equal((await ok('POST', `${url}/inativar`, {})).ativo, false)
      const reativado = await ok('POST', '/tributos-catalogo', { nome: nome.toUpperCase() })
      assert.deepEqual(reativado, { id: novo.id, nome, ativo: true, padrao: true })
      // Ativo e repetido: 200, sem alterar.
      assert.deepEqual(await ok('POST', '/tributos-catalogo', { nome: nome.toLowerCase(), padrao: false }), reativado)
      assert.equal((await ok('POST', `${url}/reativar`, {})).ativo, true)
      await recusa('PATCH', url, { nome: 'Outro' }, 422, 'validacao', 'nome')
      await recusa('PATCH', url, { ativo: false }, 422, 'validacao', 'ativo')
      await recusa('POST', '/tributos-catalogo', { nome: ' ' }, 422, 'validacao', 'nome')
      await recusa('POST', '/tributos-catalogo', { nome: 'X', id: novo.id }, 422, 'validacao', 'id')
      await recusa('PATCH', '/tributos-catalogo/00000000-0000-4000-8000-000000000000', {}, 404, 'nao_encontrado')
    })

    it('lista na ordem de cadastro, com os seis itens padrão primeiro', async () => {
      const lista = await ok<{ nome: string; padrao: boolean }[]>('GET', '/tributos-catalogo')
      assert.deepEqual(lista.slice(0, 6).map((t) => t.nome), ['Frete Internacional e Taxas', 'IPI', 'PIS', 'COFINS', 'Taxa Siscomex', 'ICMS'])
      assert.ok(lista.slice(0, 6).every((t) => t.padrao))
    })

    it('criações simultâneas do mesmo nome não duplicam', async () => {
      const nome = `Simultâneo ${sufixo()}`
      const r = await Promise.all(Array.from({ length: 4 }, () => chamar(admin, 'POST', '/tributos-catalogo', { nome })))
      assert.ok(r.every((x) => x.status === 200 || x.status === 201), JSON.stringify(r.map((x) => x.status)))
      assert.equal(r.filter((x) => x.status === 201).length, 1)
      assert.equal(new Set(r.map((x) => x.corpo.id)).size, 1)
    })
  })

  describe('usuários e convite', () => {
    const emailNovo = () => `convidado-${sufixo()}@exemplo.com.br`
    const linkDoConvite = (para: string) => {
      const e = [...cenario.emails].reverse().find((x) => x.tipo === 'convite' && x.para === para)
      assert.ok(e, 'e-mail de convite enviado')
      const url = /https?:\/\/\S+/.exec(e.texto)![0]
      return { url, token: new URL(url).searchParams.get('token')! }
    }

    it('lista sem dados de autenticação', async () => {
      const lista = await ok<Record<string, unknown>[]>('GET', '/usuarios')
      assert.ok(lista.length >= 2)
      const texto = JSON.stringify(lista)
      for (const proibido of ['authId', 'auth_id', 'password', 'senha', 'token']) assert.equal(texto.includes(proibido), false, proibido)
      assert.ok(lista.every((u) => !('authId' in u)))
    })

    it('convida: cria a conta sem senha conhecida e o convidado define a senha pelo link', async () => {
      const email = emailNovo()
      const criado = await ok('POST', '/usuarios', { nome: 'Nova Pessoa', email: email.toUpperCase(), cargo: 'Analista', papel: 'desenvolvedor' }, 201)
      assert.deepEqual(Object.keys(criado).sort(), ['ativo', 'cargo', 'criadoEm', 'email', 'id', 'nome', 'papel'])
      assert.equal(criado.email, email, 'e-mail normalizado em minúsculas')
      assert.equal(criado.papel, 'desenvolvedor')
      assert.equal(criado.ativo, true)

      // Auditoria: quem, papel e o que mudou, sem e-mail.
      const [reg] = await auditadas('usuario.criado', criado.id)
      assert.equal(reg!.usuarioId, adminId)
      assert.equal(JSON.stringify(reg).includes(email), false)

      // O e-mail traz o link do front com `convite=1` e o token.
      const { url, token } = linkDoConvite(email)
      assert.ok(url.startsWith(`${ORIGEM}/redefinir-senha?token=`))
      assert.equal(new URL(url).searchParams.get('convite'), '1')
      assert.ok(token.length >= 20)
      // Nem o token nem o link ficam no banco de auditoria.
      const todas = JSON.stringify(await cenario.db.selectFrom('auditoria').selectAll().execute())
      assert.equal(todas.includes(token), false)

      // Antes de definir a senha ninguém entra.
      const c = new Cliente(app)
      assert.equal((await c.post('/api/auth/sign-in/email', { email, password: SENHA })).statusCode, 401)

      // Definir a senha (uso único) e entrar.
      assert.equal((await c.post('/api/auth/reset-password', { token, newPassword: 'senha-do-convidado-12' })).statusCode, 200)
      assert.equal((await c.post('/api/auth/reset-password', { token, newPassword: 'outra-senha-do-convidado' })).statusCode, 400)
      const entrada = await c.post('/api/auth/sign-in/email', { email, password: 'senha-do-convidado-12' })
      assert.equal(entrada.statusCode, 200)
      assert.equal(entrada.json().user.twoFactorEnabled, false)
      // Sem TOTP ainda: nada de /interno.
      assert.equal((await c.get(`${BASE}/eu`)).statusCode, 403)
    })

    it('recusas: e-mail repetido, formato, campos extras e papel inválido', async () => {
      const email = emailNovo()
      await ok('POST', '/usuarios', { nome: 'A', email }, 201)
      await recusa('POST', '/usuarios', { nome: 'B', email: email.toUpperCase() }, 409, 'email_duplicado')
      await recusa('POST', '/usuarios', { nome: 'B', email: 'x' }, 422, 'validacao', 'email')
      await recusa('POST', '/usuarios', { nome: 'B', email: emailNovo(), papel: 'root' }, 422, 'validacao', 'papel')
      await recusa('POST', '/usuarios', { nome: 'B', email: emailNovo(), ativo: false }, 422, 'validacao', 'ativo')
      await recusa('POST', '/usuarios', { nome: 'B', email: emailNovo(), authId: 'x' }, 422, 'validacao', 'authId')
      await recusa('POST', '/usuarios', { nome: 'B', email: emailNovo(), senha: 'umasenhalonga123' }, 422, 'validacao', 'senha')
      await recusa('POST', '/usuarios', { nome: '', email: emailNovo() }, 422, 'validacao', 'nome')
      // A falha não deixa conta de acesso órfã.
      const orfas = await sql<{ n: number }>`select count(*)::int as n from auth_usuario a where not exists (select 1 from usuarios u where u.auth_id = a.id) and a.email like 'convidado-%'`.execute(cenario.db)
      assert.equal(orfas.rows[0]!.n, 0)
    })

    it('desenvolvedor só ajusta o próprio nome e cargo; o resto de usuários é do admin', async () => {
      await recusa('POST', '/usuarios', { nome: 'X', email: emailNovo() }, 403, 'proibido', undefined, dev)
      const alvo = await ok('POST', '/usuarios', { nome: 'Alvo', email: emailNovo(), papel: 'desenvolvedor' }, 201)
      await recusa('PATCH', `/usuarios/${alvo.id}`, { papel: 'admin' }, 403, 'proibido', undefined, dev)
      // Editar outra pessoa, inativar e reativar: só admin (e nada muda).
      await recusa('PATCH', `/usuarios/${alvo.id}`, { nome: 'Alvo 2' }, 403, 'proibido', undefined, dev)
      await recusa('POST', `/usuarios/${alvo.id}/inativar`, {}, 403, 'proibido', undefined, dev)
      await ok('POST', `/usuarios/${alvo.id}/inativar`, {}, 200)
      await recusa('POST', `/usuarios/${alvo.id}/reativar`, {}, 403, 'proibido', undefined, dev)
      assert.equal((await ok('GET', '/usuarios')).find((u: { id: string }) => u.id === alvo.id).ativo, false)
      await ok('POST', `/usuarios/${alvo.id}/reativar`, {}, 200)
      // O próprio nome e cargo ele ajusta, e fica registrado com o papel dele.
      const eu = await ok('PATCH', `/usuarios/${devId}`, { nome: 'Dev Ajustado', cargo: 'Dev' }, 200, dev)
      assert.equal(eu.nome, 'Dev Ajustado')
      const [reg] = await auditadas('usuario.atualizado', devId)
      assert.equal(reg!.usuarioId, devId)
      assert.equal(reg!.grupo, 'desenvolvedor')
      await recusa('PATCH', `/usuarios/${devId}`, { papel: 'admin' }, 403, 'proibido', undefined, dev)
      // Ele usa o resto do sistema normalmente.
      await ok('POST', '/processos', { clienteId, modal: 'aereo' }, 201, dev)
      await ok('PATCH', '/preferencias', { separadorNumeroPi: 'hifen' }, 200, dev)
    })

    it('PATCH: nome, cargo e papel; e-mail é imutável', async () => {
      const alvo = await ok('POST', '/usuarios', { nome: 'Alvo', email: emailNovo(), cargo: 'X', papel: 'desenvolvedor' }, 201)
      const p = await ok('PATCH', `/usuarios/${alvo.id}`, { cargo: null, papel: 'admin' })
      assert.ok(!('cargo' in p))
      assert.equal(p.papel, 'admin')
      await recusa('PATCH', `/usuarios/${alvo.id}`, { email: emailNovo() }, 422, 'validacao', 'email')
      await recusa('PATCH', `/usuarios/${alvo.id}`, { papel: 'root' }, 422, 'validacao', 'papel')
      await recusa('PATCH', `/usuarios/${alvo.id}`, { authId: 'x' }, 422, 'validacao', 'authId')
      await recusa('PATCH', `/usuarios/${crypto.randomUUID()}`, { nome: 'x' }, 404, 'nao_encontrado')
      const [reg] = await auditadas('usuario.atualizado', alvo.id)
      assert.deepEqual((reg!.valorNovo!), { cargo: null, papel: 'admin' })
    })

    it('inativar encerra as sessões na hora; reativar devolve o acesso', async () => {
      const { id, email } = await cenario.criarUsuario('admin')
      const c = new Cliente(app)
      await entrarComTotp(c, email)
      assert.equal((await c.get(`${BASE}/eu`)).statusCode, 200)
      const sessoes = async () =>
        (await sql<{ n: number }>`select count(*)::int as n from auth_sessao s join usuarios u on u.auth_id = s.user_id where u.id = ${id}`.execute(cenario.db)).rows[0]!.n
      assert.equal(await sessoes(), 1)
      assert.equal((await ok('POST', `/usuarios/${id}/inativar`, {})).ativo, false)
      assert.equal(await sessoes(), 0, 'sessões apagadas')
      assert.equal((await c.get(`${BASE}/eu`)).statusCode, 401)
      assert.equal((await ok('POST', `/usuarios/${id}/reativar`, {})).ativo, true)
      assert.equal((await c.get(`${BASE}/eu`)).statusCode, 401, 'a sessão antiga não volta')
    })

    it('não inativa a si mesmo nem o último admin ativo', async () => {
      // Deixa só dois administradores ativos: o da sessão e um segundo.
      const outro = await cenario.criarUsuario('admin')
      await sql`update usuarios set ativo = false where papel = 'admin' and id not in (${adminId}, ${outro.id})`.execute(cenario.db)
      await recusa('POST', `/usuarios/${adminId}/inativar`, {}, 409, 'auto_inativacao')
      // Com o outro admin ativo, o admin da sessão pode inativar o outro; os dois, não.
      assert.equal((await ok('POST', `/usuarios/${outro.id}/inativar`, {})).ativo, false)
      // Agora o admin da sessão é o último.
      await recusa('POST', `/usuarios/${adminId}/inativar`, {}, 409, 'auto_inativacao')
      await recusa('POST', `/usuarios/${adminId}/inativar`, {}, 403, 'proibido', undefined, dev)
      await recusa('PATCH', `/usuarios/${adminId}`, { papel: 'desenvolvedor' }, 409, 'ultimo_admin')
      assert.equal((await ok('GET', '/usuarios')).find((u: { id: string }) => u.id === adminId).ativo, true)
      // Promover o outro de volta libera.
      assert.equal((await ok('POST', `/usuarios/${outro.id}/reativar`, {})).ativo, true)
      assert.equal((await ok('POST', `/usuarios/${outro.id}/inativar`, {}, 200)).ativo, false)
    })
  })

  describe('preferências, empresa e segurança', () => {
    it('preferências: separador, próximo número e verbo PUT/PATCH', async () => {
      await ok('POST', '/processos', { clienteId, modal: 'aereo' }, 201)
      const p0 = (await ok('GET', '/preferencias')).proximoNumeroPi as number
      assert.equal((await ok('PATCH', '/preferencias', { proximoNumeroPi: p0 })).proximoNumeroPi, p0, 'igual ao atual: sem efeito')
      await recusa('PATCH', '/preferencias', { proximoNumeroPi: 1 }, 422, 'validacao', 'proximoNumeroPi')
      const maior = Math.max(...(await ok<{ numero: string }[]>('GET', '/processos')).map((p) => Number(p.numero.slice(3))))
      assert.ok(maior < p0)
      // Menor ou igual ao maior PI existente: 422 e a sequence não se mexe.
      await recusa('PATCH', '/preferencias', { proximoNumeroPi: maior }, 422, 'validacao', 'proximoNumeroPi')
      await recusa('PATCH', '/preferencias', { proximoNumeroPi: Math.max(1, maior - 5) }, 422, 'validacao', 'proximoNumeroPi')
      await recusa('PATCH', '/preferencias', { proximoNumeroPi: 1_000_000_000 }, 422, 'validacao', 'proximoNumeroPi')
      assert.equal((await ok('GET', '/preferencias')).proximoNumeroPi, p0)
      // Pode voltar a até maior + 1 (ex.: depois de saltos).
      assert.equal((await ok('PATCH', '/preferencias', { proximoNumeroPi: maior + 1 })).proximoNumeroPi, maior + 1)
      assert.equal((await ok('PATCH', '/preferencias', { proximoNumeroPi: p0 })).proximoNumeroPi, p0)
      await recusa('PATCH', '/preferencias', { proximoNumeroPi: 1.5 }, 422, 'validacao', 'proximoNumeroPi')
      await recusa('PATCH', '/preferencias', { separadorNumeroPi: 'barra' }, 422, 'validacao', 'separadorNumeroPi')
      await recusa('PATCH', '/preferencias', { outro: 1 }, 422, 'validacao', 'outro')
      const depois = await ok('PATCH', '/preferencias', { separadorNumeroPi: 'nenhum', proximoNumeroPi: p0 + 100 })
      assert.deepEqual(depois, { separadorNumeroPi: 'nenhum', proximoNumeroPi: p0 + 100 })
      assert.equal((await ok('POST', '/processos', { clienteId, modal: 'aereo' }, 201)).numero, `PI-${p0 + 100}`)
      assert.equal((await ok('PUT', '/preferencias', { separadorNumeroPi: 'hifen' })).separadorNumeroPi, 'hifen')
      assert.equal((await ok('GET', '/preferencias')).proximoNumeroPi, p0 + 101)
      assert.ok((await auditadas('preferencias.atualizada')).length >= 2)
    })

    it('dados da empresa: parcial, null limpa, dados bancários auditados com antes e depois', async () => {
      const atual = await ok('PATCH', '/empresa-config', {
        razaoSocial: 'Fiorini Ltda',
        dadosBancarios: { pix: 'chave-1', banco: 'BB' },
      })
      assert.equal(atual.razaoSocial, 'Fiorini Ltda')
      assert.equal(atual.dadosBancarios.pix, 'chave-1')
      assert.equal(atual.dadosBancarios.banco, 'BB')
      const limpo = await ok('PATCH', '/empresa-config', { razaoSocial: null, dadosBancarios: { pix: 'chave-2' } })
      assert.equal(limpo.razaoSocial, '')
      assert.equal(limpo.dadosBancarios.banco, 'BB')
      assert.deepEqual(await ok('GET', '/empresa-config'), limpo)
      assert.deepEqual(Object.keys(limpo).sort(), ['cnpj', 'dadosBancarios', 'email', 'endereco', 'nome', 'razaoSocial', 'responsavel', 'telefone'])
      await recusa('PATCH', '/empresa-config', { logoHorizontalUrl: 'x' }, 422, 'validacao', 'logoHorizontalUrl')
      await recusa('PATCH', '/empresa-config', { dadosBancarios: { senha: 'x' } }, 422, 'validacao', 'dadosBancarios.senha')
      await recusa('PATCH', '/empresa-config', { cnpj: '11.111.111/1111-11' }, 422, 'validacao', 'cnpj')
      await recusa('PATCH', '/empresa-config', { email: 'sem-arroba' }, 422, 'validacao', 'email')
      await ok('PATCH', '/empresa-config', { cnpj: cnpjDe() })
      const reg = (await auditadas('empresa_config.atualizada')).find((r) => JSON.stringify(r.valorNovo).includes('chave-2'))
      assert.ok(reg, 'a troca do PIX está na auditoria')
      assert.equal((reg.valorAnterior!).pix, 'chave-1')
    })

    it('configuração de segurança: limites no servidor e restaurar padrão', async () => {
      const url = '/configuracao-seguranca'
      const atual = await ok('PATCH', url, { otpValidadeMin: 10 })
      assert.equal(atual.otpValidadeMin, 10)
      assert.equal(atual.atualizadoPor, adminId)
      assert.match(atual.atualizadoEm, /^\d{4}-\d\d-\d\dT.*Z$/)
      await recusa('PATCH', url, { otpValidadeMin: 31 }, 422, 'validacao', 'otpValidadeMin')
      await recusa('PATCH', url, { otpValidadeMin: 0 }, 422, 'validacao', 'otpValidadeMin')
      await recusa('PATCH', url, { otpTentativas: 3.5 }, 422, 'validacao', 'otpTentativas')
      await recusa('PATCH', url, { otpTentativas: '3' }, 422, 'validacao', 'otpTentativas')
      await recusa('PATCH', url, { atualizadoPor: adminId }, 422, 'validacao', 'atualizadoPor')
      await recusa('PATCH', url, { atualizadoEm: '2020-01-01T00:00:00Z' }, 422, 'validacao', 'atualizadoEm')
      assert.equal((await ok('GET', url)).otpValidadeMin, 10)
      const reg = (await auditadas('configuracao_seguranca.atualizada')).at(-1)!
      assert.deepEqual((reg.valorAnterior!), { otpValidadeMin: 5 })
      assert.deepEqual((reg.valorNovo!), { otpValidadeMin: 10 })
      const padrao = await ok('POST', `${url}/restaurar-padrao`, {})
      assert.equal(padrao.otpValidadeMin, 5)
      assert.equal(padrao.linkValidadeDiasPosEncerramento, 30)
      await recusa('POST', `${url}/restaurar-padrao`, { x: 1 }, 422, 'validacao', 'x')
      // O banco também barra valores fora do limite (última barreira).
      await assert.rejects(sql`update configuracao_seguranca set otp_validade_min = 99`.execute(cenario.db))
    })
  })

  describe('higiene', () => {
    it('toda resposta sem cache e sem rastro de segredo; auditoria sem dados pessoais', async () => {
      const r = await admin.get(`${BASE}/processos`)
      assert.equal(r.headers['cache-control'], 'no-store')
      assert.equal(r.headers['x-content-type-options'], 'nosniff')
      const erro = await admin.requisitar('POST', `${BASE}/empresas`, { nomeFantasia: 'Sigilo-123', campoErrado: 'valor-sigiloso' })
      assert.equal(erro.statusCode, 422)
      assert.equal(erro.body.includes('valor-sigiloso'), false)
      assert.equal(erro.body.includes('Sigilo-123'), false)
    })

    it('GET /processos devolve só entidades completas (sem nulos)', async () => {
      const lista = await ok<Record<string, unknown>[]>('GET', '/processos')
      for (const p of lista) for (const [k, v] of Object.entries(p)) assert.notEqual(v, null, k)
    })

    it('transação: erro no meio de uma escrita não deixa meia mudança', async () => {
      const novo = await ok('POST', '/processos', { clienteId, modal: 'aereo' }, 201)
      // exportador inexistente na mesma requisição que mudaria o navio: nada muda.
      await recusa('PATCH', `/processos/${novo.id}`, { navio: 'MUDOU', exportadorId: clienteId }, 422, 'validacao', 'exportadorId')
      assert.ok(!('navio' in (await ok('GET', `/processos/${novo.id}`))))
    })
  })

  describe('GET /processos/{id}/auditoria', () => {
    const novoPi = async () => (await ok('POST', '/processos', { clienteId, modal: 'maritimo' }, 201)).id as string

    /** PI com várias operações: criação, status, patch auditado, comentário visível, numerário. */
    async function piComHistorico() {
      const pi = await novoPi()
      await ok('POST', `/processos/${pi}/status`, { status: 'em_andamento' })
      await ok('PATCH', `/processos/${pi}`, { numeroDi: '24/1234567-8' })
      const c = await ok('POST', `/processos/${pi}/comentarios`, { texto: 'SEGREDO-DO-COMENTARIO', visivelNoPortal: true }, 201)
      await ok('PATCH', `/processos/${pi}/comentarios/${c.comentarios[0].id}`, { visivelNoPortal: false })
      await ok('PUT', `/processos/${pi}/numerario`, { invoice: 'INV-1', cotacaoMoeda: 5.1, tributos: [{ descricao: 'II', valor: 100 }] }, 201)
      return pi
    }

    it('lista os eventos do PI do mais recente ao mais antigo, com autor e mudanças', async () => {
      const pi = await piComHistorico()
      const r = await chamar(admin, 'GET', `/processos/${pi}/auditoria`)
      assert.equal(r.status, 200)
      assert.deepEqual(
        r.corpo.itens.map((i: { acao: string }) => i.acao),
        [
          'numerario.gravado',
          'comentario.visibilidade_alterada',
          'comentario.visibilidade_alterada',
          'processo.atualizado',
          'processo.status_alterado',
          'processo.criado',
        ],
      )
      const instantes = r.corpo.itens.map((i: { criadoEm: string }) => i.criadoEm)
      assert.deepEqual([...instantes].sort().reverse(), instantes)
      assert.match(instantes[0], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
      const status = r.corpo.itens.find((i: { acao: string }) => i.acao === 'processo.status_alterado')
      assert.deepEqual(status.autor, { id: adminId, nome: 'Pessoa de Teste', papel: 'admin' })
      assert.equal(status.entidade, 'processos')
      assert.equal(status.entidadeId, pi)
      assert.deepEqual(status.mudancas, [{ campo: 'status', antes: 'rascunho', depois: 'em_andamento' }])
      const comentario = r.corpo.itens.filter((i: { acao: string }) => i.acao.startsWith('comentario.'))
      assert.ok(comentario.every((i: { entidade: string }) => i.entidade === 'comentarios'))
      assert.deepEqual(comentario[0].mudancas, [{ campo: 'visivelNoPortal', antes: true, depois: false }])
      assert.equal(r.corpo.proximoCursor, null)
    })

    it('só traz eventos do PI pedido (isolamento) e responde com no-store', async () => {
      const a = await piComHistorico()
      const b = await novoPi()
      const doB = await ok<{ itens: { entidadeId: string }[] }>('GET', `/processos/${b}/auditoria`)
      assert.equal(doB.itens.length, 1)
      assert.equal(doB.itens[0]!.entidadeId, b)
      const doA = await ok<{ itens: { id: string }[] }>('GET', `/processos/${a}/auditoria`)
      assert.equal(doA.itens.length, 6)
      const r = await admin.requisitar('GET', `${BASE}/processos/${a}/auditoria`)
      assert.equal(r.headers['cache-control'], 'no-store')
    })

    it('filtra por ação e por período', async () => {
      const pi = await piComHistorico()
      const f = await ok<{ itens: { acao: string }[] }>('GET', `/processos/${pi}/auditoria?acao=comentario.visibilidade_alterada`)
      assert.equal(f.itens.length, 2)
      const dia = hoje()
      assert.equal((await ok<{ itens: unknown[] }>('GET', `/processos/${pi}/auditoria?de=${dia}&ate=${dia}`)).itens.length, 6)
      assert.equal((await ok<{ itens: unknown[] }>('GET', `/processos/${pi}/auditoria?ate=2000-01-01`)).itens.length, 0)
      assert.equal((await ok<{ itens: unknown[] }>('GET', `/processos/${pi}/auditoria?acao=nao.existe`)).itens.length, 0)
    })

    it('pagina por cursor sem repetir nem perder itens', async () => {
      const pi = await piComHistorico()
      const todos = await ok<{ itens: { id: string }[] }>('GET', `/processos/${pi}/auditoria`)
      const vistos: string[] = []
      let cursor: string | null = null
      let paginas = 0
      do {
        const p: { itens: { id: string }[]; proximoCursor: string | null } = await ok(
          'GET',
          `/processos/${pi}/auditoria?limite=4${cursor ? `&cursor=${cursor}` : ''}`,
        )
        vistos.push(...p.itens.map((i) => i.id))
        cursor = p.proximoCursor
        paginas++
      } while (cursor)
      assert.equal(paginas, 2)
      assert.deepEqual(vistos, todos.itens.map((i) => i.id))
    })

    it('recusa parâmetro desconhecido, limite fora da faixa, data e cursor inválidos', async () => {
      const pi = await novoPi()
      await recusa('GET', `/processos/${pi}/auditoria?usuarioId=x`, undefined, 422, 'validacao', 'usuarioId')
      await recusa('GET', `/processos/${pi}/auditoria?limite=101`, undefined, 422, 'validacao', 'limite')
      await recusa('GET', `/processos/${pi}/auditoria?limite=0`, undefined, 422, 'validacao', 'limite')
      await recusa('GET', `/processos/${pi}/auditoria?de=ontem`, undefined, 422, 'validacao', 'de')
      await recusa('GET', `/processos/${pi}/auditoria?de=2026-02-02&ate=2026-01-01`, undefined, 422, 'validacao', 'ate')
      await recusa('GET', `/processos/${pi}/auditoria?acao='%20or%201=1`, undefined, 422, 'validacao', 'acao')
      await recusa('GET', `/processos/${pi}/auditoria?cursor=${'a'.repeat(30)}`, undefined, 422, 'validacao', 'cursor')
    })

    it('PI inexistente: 404; id malformado: 400', async () => {
      await recusa('GET', `/processos/${crypto.randomUUID()}/auditoria`, undefined, 404, 'nao_encontrado')
      await recusa('GET', '/processos/nao-e-uuid/auditoria', undefined, 400, 'requisicao_invalida')
    })

    it('desenvolvedor também lê', async () => {
      const pi = await novoPi()
      const r = await ok<{ itens: unknown[] }>('GET', `/processos/${pi}/auditoria`, undefined, 200, dev)
      assert.equal(r.itens.length, 1)
    })

    it('não expõe texto de comentário, e-mail, IP nem campos internos', async () => {
      const pi = await piComHistorico()
      const bruto = (await admin.requisitar('GET', `${BASE}/processos/${pi}/auditoria`)).body
      for (const proibido of ['SEGREDO-DO-COMENTARIO', '@exemplo.com.br', 'ipTruncado', 'ip_truncado', 'password', 'senha', 'token', 'totp', 'processoId', 'usuarioId', 'grupo']) {
        assert.ok(!bruto.toLowerCase().includes(proibido.toLowerCase()), `vazou: ${proibido}`)
      }
      const chaves = Object.keys(JSON.parse(bruto).itens[0]).sort()
      assert.deepEqual(chaves, ['acao', 'autor', 'criadoEm', 'entidade', 'entidadeId', 'id', 'mudancas'])
    })

    it('filtra chave sensível gravada por engano e mostra autor inativo', async () => {
      const pi = await novoPi()
      const { id: outro } = await cenario.criarUsuario('admin')
      await cenario.db
        .insertInto('auditoria')
        .values({
          usuarioId: outro,
          grupo: 'admin',
          acao: 'processo.atualizado',
          entidade: 'processos',
          entidadeId: pi,
          processoId: pi,
          valorAnterior: JSON.stringify({ numeroDi: 'a', senhaX: 'x1', email: 'a@b.c' }),
          valorNovo: JSON.stringify({ numeroDi: 'b', senhaX: 'x2', email: 'd@e.f' }),
        })
        .execute()
      await sql`update usuarios set ativo = false where id = ${outro}`.execute(cenario.db)
      const r = await ok<{ itens: { acao: string; autor: { id: string } | null; mudancas: unknown[] }[] }>('GET', `/processos/${pi}/auditoria`)
      const item = r.itens.find((i) => i.autor?.id === outro)!
      assert.deepEqual(item.mudancas, [{ campo: 'numeroDi', antes: 'a', depois: 'b' }])
    })
  })
})
