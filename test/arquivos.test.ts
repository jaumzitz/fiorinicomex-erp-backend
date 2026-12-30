// Anexos e imagens da empresa (Etapa 4) contra o banco de teste, com sessão
// real. Cada teste cria os próprios dados. Os arquivos vão para uma pasta
// temporária do sistema, apagada ao fechar o app.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'
import pg from 'pg'
import { Armazenamento } from '../src/armazenamento/disco.js'
import { cabecalhoDisposicao, sanitizarNome } from '../src/armazenamento/nomes.js'
import { lerConfig } from '../src/config.js'

const SMTP_OK = { SMTP_HOST: 'smtp.exemplo.com', SMTP_PORT: '587', SMTP_USUARIO: 'a@exemplo.com', SMTP_SENHA: 's', SMTP_REMETENTE_NOME: 'Netuno', SMTP_REMETENTE_ENDERECO: 'a@exemplo.com' }
import { urlBanco } from '../src/banco/url.js'
import { Cliente, ORIGEM, SENHA, criarCenario, entrarComTotp, motivoPular } from './auxiliar-auth.js'

const BASE = '/api/interno'
const MB = 1024 * 1024

// ---------- Arquivos de exemplo (conteúdo real, não só o cabeçalho) ----------

const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n')

function png(largura = 1, altura = 1, extra = 0): Buffer {
  const ihdr = Buffer.alloc(25)
  ihdr.writeUInt32BE(13, 0)
  ihdr.write('IHDR', 4, 'latin1')
  ihdr.writeUInt32BE(largura, 8)
  ihdr.writeUInt32BE(altura, 12)
  ihdr[16] = 8
  ihdr[17] = 6
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr, Buffer.alloc(extra, 7)])
}

function jpeg(largura: number, altura: number): Buffer {
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, altura >> 8, altura & 255, largura >> 8, largura & 255, 0x01, 0x01, 0x11, 0x00])
  return Buffer.concat([Buffer.from([0xff, 0xd8]), sof, Buffer.from([0xff, 0xd9])])
}

function webp(largura: number, altura: number): Buffer {
  const b = Buffer.alloc(30)
  b.write('RIFF', 0, 'latin1')
  b.writeUInt32LE(22, 4)
  b.write('WEBPVP8X', 8, 'latin1')
  b.writeUInt32LE(10, 16)
  b.writeUIntLE(largura - 1, 24, 3)
  b.writeUIntLE(altura - 1, 27, 3)
  return b
}

/** ZIP sem compressão com os nomes dados (basta para o diretório central). */
function zip(nomes: string[]): Buffer {
  const locais: Buffer[] = []
  const centrais: Buffer[] = []
  let posicao = 0
  for (const nome of nomes) {
    const n = Buffer.from(nome)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(n.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(n.length, 28)
    central.writeUInt32LE(posicao, 42)
    locais.push(local, n)
    centrais.push(central, n)
    posicao += local.length + n.length
  }
  const dir = Buffer.concat(centrais)
  const fim = Buffer.alloc(22)
  fim.writeUInt32LE(0x06054b50, 0)
  fim.writeUInt16LE(nomes.length, 8)
  fim.writeUInt16LE(nomes.length, 10)
  fim.writeUInt32LE(dir.length, 12)
  fim.writeUInt32LE(posicao, 16)
  return Buffer.concat([...locais, dir, fim])
}

const XLSX = zip(['[Content_Types].xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml'])
const XLSM = zip(['[Content_Types].xml', 'xl/workbook.xml', 'xl/vbaProject.bin'])
const DOCX = zip(['[Content_Types].xml', 'word/document.xml'])
const CSV = Buffer.from('codigo;descricao;valor\n1;Peça de reposição;10,50\n', 'latin1')
const XML = Buffer.from('<?xml version="1.0" encoding="UTF-8"?>\n<nfe><total>10</total></nfe>\n')
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
const HTML = Buffer.from('<!DOCTYPE html><html><script>alert(1)</script></html>')
const EXE = Buffer.concat([Buffer.from('MZ'), randomBytes(200)])

// ---------- Multipart manual ----------

interface Parte {
  nome: string
  arquivo?: string
  tipo?: string
  conteudo: Buffer | string
}

function corpoMultipart(partes: Parte[]) {
  const limite = `----teste${randomBytes(8).toString('hex')}`
  const blocos: Buffer[] = []
  for (const p of partes) {
    const arquivo = p.arquivo === undefined ? '' : `; filename="${p.arquivo}"`
    const tipo = p.arquivo === undefined ? '' : `Content-Type: ${p.tipo ?? 'application/octet-stream'}\r\n`
    blocos.push(
      Buffer.from(`--${limite}\r\nContent-Disposition: form-data; name="${p.nome}"${arquivo}\r\n${tipo}\r\n`, 'utf8'),
      Buffer.from(p.conteudo),
      Buffer.from('\r\n'),
    )
  }
  blocos.push(Buffer.from(`--${limite}--\r\n`))
  return { payload: Buffer.concat(blocos), tipo: `multipart/form-data; boundary=${limite}` }
}

const arquivoUnico = (nome: string, conteudo: Buffer | string, campo = 'arquivo'): Parte[] => [
  { nome: campo, arquivo: nome, conteudo },
]

/** Lista os arquivos definitivos (caminhos relativos), fora de `tmp/`. */
async function definitivos(raiz: string, dir = ''): Promise<string[]> {
  const achados: string[] = []
  for (const e of await readdir(join(raiz, dir), { withFileTypes: true })) {
    if (dir === '' && e.name === 'tmp') continue
    const rel = dir ? `${dir}/${e.name}` : e.name
    if (e.isDirectory()) achados.push(...(await definitivos(raiz, rel)))
    else achados.push(rel)
  }
  return achados.sort()
}

const temporarios = async (raiz: string) => (await readdir(join(raiz, 'tmp'))).filter((n) => n.endsWith('.part'))

describe('arquivos (unidade)', () => {
  it('sanitiza nomes: sem caminho, controle, direção invertida ou nome reservado', () => {
    assert.equal(sanitizarNome('../../../etc/passwd'), 'passwd')
    assert.equal(sanitizarNome('..\\..\\windows\\system32\\a.dll'), 'a.dll')
    assert.equal(sanitizarNome('relatório final.pdf'), 'relatório final.pdf')
    assert.equal(sanitizarNome('nota\u0000\r\n.pdf'), 'nota.pdf')
    assert.equal(sanitizarNome('gpj.\u202Eexe'), 'gpj.exe')
    assert.equal(sanitizarNome('CON.txt'), '_CON.txt')
    assert.equal(sanitizarNome('...'), 'arquivo')
    assert.equal(sanitizarNome(''), 'arquivo')
    assert.equal(sanitizarNome('<a|b>?.pdf'), '_a_b__.pdf')
    const longo = sanitizarNome(`${'a'.repeat(400)}.pdf`)
    assert.ok(longo.length <= 150 && longo.endsWith('.pdf'))
  })

  it('Content-Disposition escapa aspas, quebra de linha e não-ASCII', () => {
    const c = cabecalhoDisposicao('attachment', 'a"b\r\nSet-Cookie: x=1ç.pdf')
    assert.ok(!/[\r\n]/.test(c))
    assert.ok(c.startsWith('attachment; filename="a_b__Set-Cookie_ x_1_.pdf"'))
    assert.ok(c.includes("filename*=UTF-8''a%22b%0D%0ASet-Cookie%3A%20x%3D1%C3%A7.pdf"))
  })

  it('a raiz recusa caminho fora do formato gerado pelo servidor', () => {
    const a = new Armazenamento(join(process.cwd(), 'tmp', 'armazenamento-unidade'))
    const u = '11111111-1111-4111-8111-111111111111'
    assert.ok(a.resolver(`${u}/${u}`).startsWith(a.raiz))
    assert.ok(a.resolver(`empresa/logo-${u}`).startsWith(a.raiz))
    for (const ruim of ['../x', '..', '/etc/passwd', 'C:\\x', `${u}/../${u}`, `${u}/${u}/x`, `empresa/../${u}`, 'empresa/logo-x', '']) {
      assert.throws(() => a.resolver(ruim), Error, ruim)
    }
  })

  it('em produção a pasta de arquivos precisa ser absoluta', () => {
    const base = { BETTER_AUTH_SECRET: 'x'.repeat(32), NODE_ENV: 'production', ...SMTP_OK }
    assert.throws(() => lerConfig({ ...base, ARMAZENAMENTO_DIR: 'tmp/a' }), /ARMAZENAMENTO_DIR/)
    const raiz = process.platform === 'win32' ? 'C:\\netuno\\anexos' : '/srv/netuno/anexos'
    assert.equal(lerConfig({ ...base, ARMAZENAMENTO_DIR: raiz }).ARMAZENAMENTO_DIR, raiz)
    assert.equal(lerConfig({ BETTER_AUTH_SECRET: 'x'.repeat(32) }).ARMAZENAMENTO_DIR, 'tmp/armazenamento')
  })
})

describe('anexos e imagens da empresa (banco de teste)', { skip: motivoPular }, () => {
  const cenario = criarCenario()
  const raiz = cenario.armazenamentoDir
  let app: FastifyInstance
  let admin: Cliente
  let dev: Cliente
  let clienteId: string
  let piA: string
  let piB: string

  async function json(c: Cliente, metodo: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, corpo?: unknown) {
    const r = await c.requisitar(metodo, `${BASE}${url}`, corpo)
    return { status: r.statusCode, corpo: r.body ? (r.json() as any) : undefined } // eslint-disable-line @typescript-eslint/no-explicit-any
  }

  async function enviar(
    c: Cliente,
    url: string,
    partes: Parte[],
    opcoes: { origem?: string | null; tipo?: string; corpo?: Buffer } = {},
  ) {
    const m = corpoMultipart(partes)
    const headers: Record<string, string> = { 'content-type': opcoes.tipo ?? m.tipo }
    if (c.cookies.size) headers.cookie = [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    const origem = opcoes.origem === undefined ? ORIGEM : opcoes.origem
    if (origem) headers.origin = origem
    const r = await app.inject({ method: 'POST', url: `${BASE}${url}`, headers, remoteAddress: c.ip, payload: opcoes.corpo ?? m.payload })
    return { status: r.statusCode, corpo: r.body && r.headers['content-type']?.toString().includes('json') ? (r.json() as any) : undefined } // eslint-disable-line @typescript-eslint/no-explicit-any
  }

  async function baixar(c: Cliente, url: string) {
    const headers: Record<string, string> = {}
    if (c.cookies.size) headers.cookie = [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    return app.inject({ method: 'GET', url: `${url.startsWith('/api') ? '' : BASE}${url}`, headers, remoteAddress: c.ip })
  }

  /** Sobe o arquivo no PI e devolve o `Anexo` criado (a resposta é só o anexo, não o PI). */
  async function anexar(pi: string, nome: string, conteudo: Buffer, c = admin) {
    const r = await enviar(c, `/processos/${pi}/anexos`, arquivoUnico(nome, conteudo))
    assert.equal(r.status, 201, JSON.stringify(r.corpo))
    return { anexo: r.corpo }
  }

  const recusaUpload = async (nome: string, conteudo: Buffer, status: number, motivo: string, pi = piA) => {
    const antes = await definitivos(raiz)
    const r = await enviar(admin, `/processos/${pi}/anexos`, arquivoUnico(nome, conteudo))
    assert.equal(r.status, status, JSON.stringify(r.corpo))
    assert.equal(r.corpo.campos?.[0]?.motivo, motivo, JSON.stringify(r.corpo))
    assert.deepEqual(await definitivos(raiz), antes, 'nenhum arquivo definitivo')
    assert.deepEqual(await temporarios(raiz), [], 'nenhum temporário')
  }

  const auditoria = (acao: string, entidadeId?: string) =>
    cenario.db
      .selectFrom('auditoria')
      .selectAll()
      .where('acao', '=', acao)
      .$if(entidadeId !== undefined, (q) => q.where('entidadeId', '=', entidadeId!))
      .execute()

  before(async () => {
    app = await cenario.app()
    const a = await cenario.criarUsuario('admin')
    admin = new Cliente(app)
    await entrarComTotp(admin, a.email)
    const d = await cenario.criarUsuario('desenvolvedor')
    dev = new Cliente(app)
    await entrarComTotp(dev, d.email)
    const nome = `Cliente Arquivos ${randomBytes(3).toString('hex')}`
    const e = await json(admin, 'POST', '/empresas', { nomeFantasia: nome, razaoSocial: nome, tiposRelacionamento: ['cliente'], estrangeira: false })
    assert.equal(e.status, 201)
    clienteId = e.corpo.id
    piA = (await json(admin, 'POST', '/processos', { clienteId, modal: 'maritimo' })).corpo.id
    piB = (await json(admin, 'POST', '/processos', { clienteId, modal: 'aereo' })).corpo.id
  })
  after(async () => {
    await app.close()
    await cenario.db.destroy()
  })

  describe('barreiras', () => {
    const anonimo = () => new Cliente(app)

    it('sem sessão: 401 em todas as rotas de arquivo', async () => {
      const u = '00000000-0000-4000-8000-000000000000'
      const c = anonimo()
      assert.equal((await enviar(c, `/processos/${piA}/anexos`, arquivoUnico('a.pdf', PDF))).status, 401)
      assert.equal((await baixar(c, `/processos/${piA}/anexos/${u}/download`)).statusCode, 401)
      assert.equal((await json(c, 'PATCH', `/processos/${piA}/anexos/${u}`, {})).status, 401)
      assert.equal((await json(c, 'DELETE', `/processos/${piA}/anexos/${u}`)).status, 401)
      assert.equal((await enviar(c, '/empresa-config/imagens/logo', arquivoUnico('a.png', png()))).status, 401)
      assert.equal((await json(c, 'PATCH', `/processos/${piA}/anexos/${u}`, { visivelNoPortal: true })).status, 401)
      assert.equal((await json(c, 'GET', '/configuracao-anexos')).status, 401)
      assert.equal((await json(c, 'PUT', '/configuracao-anexos', {})).status, 401)
      assert.equal((await json(c, 'GET', '/anexos/tipos-aceitos')).status, 401)
      assert.equal((await json(c, 'DELETE', '/empresa-config/imagens/logo')).status, 401)
    })

    it('sessão sem TOTP confirmado: 403 totp_pendente', async () => {
      const u = await cenario.criarUsuario('admin')
      const c = new Cliente(app)
      assert.equal((await c.post('/api/auth/sign-in/email', { email: u.email, password: SENHA })).statusCode, 200)
      const r = await enviar(c, `/processos/${piA}/anexos`, arquivoUnico('a.pdf', PDF))
      assert.equal(r.status, 403)
      assert.equal(r.corpo.codigo, 'totp_pendente')
    })

    it('Origin ausente ou errada em escrita: 403 e nada gravado', async () => {
      const antes = await definitivos(raiz)
      for (const origem of [null, 'https://atacante.exemplo']) {
        const r = await enviar(admin, `/processos/${piA}/anexos`, arquivoUnico('a.pdf', PDF), { origem })
        assert.equal(r.status, 403)
        assert.equal(r.corpo.codigo, 'origem_invalida')
        const i = await enviar(admin, '/empresa-config/imagens/logo', arquivoUnico('a.png', png()), { origem })
        assert.equal(i.status, 403)
      }
      assert.deepEqual(await definitivos(raiz), antes)
    })

    it('usuário inativado perde o acesso aos arquivos na hora', async () => {
      const d = await cenario.criarUsuario('desenvolvedor')
      const outro = new Cliente(app)
      await entrarComTotp(outro, d.email)
      const { anexo } = await anexar(piA, 'doc.pdf', PDF, outro)
      const url = `/processos/${piA}/anexos/${anexo.id}/download`
      assert.equal((await baixar(outro, url)).statusCode, 200)
      assert.equal((await json(admin, 'POST', `/usuarios/${d.id}/inativar`)).status, 200)
      assert.equal((await baixar(outro, url)).statusCode, 401)
      assert.equal((await enviar(outro, `/processos/${piA}/anexos`, arquivoUnico('a.pdf', PDF))).status, 401)
    })
  })

  describe('anexos: caminho feliz', () => {
    it('sobe, lista no PI, baixa os mesmos bytes e grava auditoria sem nome nem conteúdo', async () => {
      const antes = Date.now()
      const { anexo } = await anexar(piA, 'invoice.pdf', PDF)
      assert.equal(anexo.nomeArquivo, 'invoice.pdf')
      assert.equal(anexo.nomeOriginal, 'invoice.pdf')
      assert.equal(anexo.tipoMime, 'application/pdf')
      assert.equal(anexo.tamanhoBytes, PDF.length)
      assert.equal(anexo.visivelNoPortal, false)
      assert.ok(new Date(anexo.enviadoEm).getTime() >= antes - 5000, 'enviadoEm do servidor')
      assert.equal(anexo.url, undefined)
      assert.deepEqual(Object.keys(anexo).sort(), ['enviadoEm', 'id', 'nomeArquivo', 'nomeOriginal', 'tamanhoBytes', 'tipoMime', 'visivelNoPortal'])
      const doPi = (await json(admin, 'GET', `/processos/${piA}`)).corpo
      assert.ok(doPi.anexos.some((a: { id: string }) => a.id === anexo.id), 'o anexo aparece no PI')

      // No disco: só UUIDs do servidor, nunca o nome enviado.
      const linha = await cenario.db.selectFrom('anexos').selectAll().where('id', '=', anexo.id).executeTakeFirstOrThrow()
      assert.equal(linha.storagePath, `${piA}/${anexo.id}`)
      assert.ok((await definitivos(raiz)).includes(`${piA}/${anexo.id}`))
      assert.ok(!(await definitivos(raiz)).some((p) => p.includes('invoice')))
      assert.deepEqual(await temporarios(raiz), [])

      const r = await baixar(admin, `/processos/${piA}/anexos/${anexo.id}/download`)
      assert.equal(r.statusCode, 200)
      assert.deepEqual(r.rawPayload, PDF)
      assert.equal(r.headers['content-type'], 'application/pdf')
      assert.equal(r.headers['content-length'], String(PDF.length))
      assert.match(String(r.headers['content-disposition']), /^attachment; filename="invoice\.pdf"/)
      assert.equal(r.headers['x-content-type-options'], 'nosniff')
      assert.match(String(r.headers['content-security-policy']), /sandbox/)
      assert.equal(r.headers['cache-control'], 'no-store')

      const [aud] = await auditoria('anexo.enviado', anexo.id)
      assert.ok(aud)
      const texto = JSON.stringify(aud)
      assert.ok(!texto.includes('invoice') && !texto.includes('%PDF'))
      assert.deepEqual(aud.valorNovo, { processoId: piA, tipoMime: 'application/pdf', tamanhoBytes: PDF.length })
    })

    it('aceita imagem (inline), planilha, documento, CSV e XML pelo conteúdo', async () => {
      const casos: [string, Buffer, string, 'inline' | 'attachment'][] = [
        ['foto.png', png(), 'image/png', 'inline'],
        ['foto.jpeg', jpeg(10, 10), 'image/jpeg', 'inline'],
        ['foto.webp', webp(10, 10), 'image/webp', 'inline'],
        ['packing.xlsx', XLSX, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'attachment'],
        ['contrato.docx', DOCX, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'attachment'],
        ['itens.csv', CSV, 'text/csv', 'attachment'],
        ['nfe.xml', XML, 'application/xml', 'attachment'],
      ]
      for (const [nome, conteudo, mime, disposicao] of casos) {
        const { anexo } = await anexar(piA, nome, conteudo)
        assert.equal(anexo.tipoMime, mime, nome)
        const r = await baixar(admin, `/processos/${piA}/anexos/${anexo.id}/download`)
        assert.equal(r.statusCode, 200, nome)
        assert.deepEqual(r.rawPayload, conteudo, nome)
        assert.ok(String(r.headers['content-disposition']).startsWith(disposicao), nome)
        assert.equal(r.headers['content-type'], mime, nome)
        assert.equal(r.headers['x-content-type-options'], 'nosniff')
      }
    })

    it('nome com acento chega em UTF-8 e o cabeçalho de download o codifica', async () => {
      const { anexo } = await anexar(piA, 'relatório açaí.pdf', PDF)
      assert.equal(anexo.nomeArquivo, 'relatório açaí.pdf')
      const r = await baixar(admin, `/processos/${piA}/anexos/${anexo.id}/download`)
      assert.match(String(r.headers['content-disposition']), /filename\*=UTF-8''relat%C3%B3rio%20a%C3%A7a%C3%AD\.pdf$/)
    })

    it('o desenvolvedor também envia e baixa (os dois papéis veem tudo)', async () => {
      const { anexo } = await anexar(piA, 'dev.pdf', PDF, dev)
      assert.equal((await baixar(dev, `/processos/${piA}/anexos/${anexo.id}/download`)).statusCode, 200)
    })

    it('aceita arquivo de exatamente 25 MB e recusa 1 byte a mais, sem sobras', async () => {
      const exato = Buffer.concat([PDF, Buffer.alloc(25 * MB - PDF.length, 0x20)])
      assert.equal(exato.length, 25 * MB)
      const { anexo } = await anexar(piA, 'grande.pdf', exato)
      assert.equal(anexo.tamanhoBytes, 25 * MB)
      assert.equal((await stat(join(raiz, piA, anexo.id))).size, 25 * MB)
      await recusaUpload('grande.pdf', Buffer.concat([exato, Buffer.from('x')]), 422, 'acima_do_maximo')
      await recusaUpload('enorme.pdf', Buffer.concat([PDF, Buffer.alloc(30 * MB, 0x20)]), 422, 'acima_do_maximo')
    })
  })

  describe('anexos: conteúdo e nome hostis', () => {
    it('recusa pelo conteúdo, qualquer que seja a extensão ou o Content-Type', async () => {
      await recusaUpload('x.pdf', EXE, 422, 'tipo_nao_permitido')
      await recusaUpload('x.png', SVG, 422, 'tipo_nao_permitido')
      await recusaUpload('x.svg', SVG, 422, 'tipo_nao_permitido')
      await recusaUpload('x.html', HTML, 422, 'tipo_nao_permitido')
      await recusaUpload('x.csv', HTML, 422, 'tipo_nao_permitido')
      await recusaUpload('x.xml', SVG, 422, 'tipo_nao_permitido')
      await recusaUpload('x.xml', Buffer.from('{"a":1}'), 422, 'tipo_nao_permitido')
      await recusaUpload('x.csv', Buffer.concat([CSV, Buffer.from([0])]), 422, 'tipo_nao_permitido')
      await recusaUpload('x.txt', Buffer.from('texto qualquer'), 422, 'tipo_nao_permitido')
      await recusaUpload('sem-extensao', CSV, 422, 'tipo_nao_permitido')
      await recusaUpload('x.xlsx', zip(['a.txt']), 422, 'tipo_nao_permitido')
      await recusaUpload('x.xlsx', XLSM, 422, 'tipo_nao_permitido')
      await recusaUpload('x.zip', zip(['[Content_Types].xml']), 422, 'tipo_nao_permitido')
      await recusaUpload('x.doc', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0]), 422, 'tipo_nao_permitido')
      await recusaUpload('x.pdf', Buffer.from(' %PDF-1.4'), 422, 'tipo_nao_permitido')
    })

    it('arquivo vazio ou sem parte de arquivo: 422', async () => {
      await recusaUpload('vazio.pdf', Buffer.alloc(0), 422, 'arquivo_vazio')
      const antes = await definitivos(raiz)
      const r = await enviar(admin, `/processos/${piA}/anexos`, [])
      assert.equal(r.status, 422)
      assert.equal(r.corpo.campos[0].motivo, 'obrigatorio')
      assert.deepEqual(await definitivos(raiz), antes)
    })

    it('Content-Type mentiroso não vale: PDF declarado como imagem entra como PDF', async () => {
      const r = await enviar(admin, `/processos/${piA}/anexos`, [{ nome: 'arquivo', arquivo: 'a.png', tipo: 'image/png', conteudo: PDF }])
      assert.equal(r.status, 201)
      const a = r.corpo
      assert.equal(a.tipoMime, 'application/pdf')
      assert.equal(a.nomeArquivo, 'a.png.pdf')
    })

    it('extensão enganosa é corrigida para a do tipo real; o nome enviado fica sanitizado', async () => {
      const { anexo } = await anexar(piA, 'programa.exe', PDF)
      assert.equal(anexo.nomeArquivo, 'programa.exe.pdf')
      assert.equal(anexo.nomeOriginal, 'programa.exe')
      const r = await baixar(admin, `/processos/${piA}/anexos/${anexo.id}/download`)
      assert.match(String(r.headers['content-disposition']), /filename="programa\.exe\.pdf"/)
    })

    it('nome com ../ ou ..\\ vira só o último componente e nada sai da pasta de arquivos', async () => {
      const antes = new Set(await definitivos(raiz))
      for (const [enviado, esperado] of [
        ['../../../../etc/passwd.pdf', 'passwd.pdf'],
        ['..\\..\\windows\\win.ini.pdf', 'win.ini.pdf'],
        ['/etc/shadow.pdf', 'shadow.pdf'],
        ['C:\\Users\\x\\segredo.pdf', 'segredo.pdf'],
        ['gpj.\u202Efdp', 'gpj.fdp'],
      ] as const) {
        const { anexo } = await anexar(piA, enviado, PDF)
        assert.equal(anexo.nomeOriginal, esperado, enviado)
        assert.ok(anexo.nomeArquivo.endsWith('.pdf'))
        assert.ok(!/[\\/]/.test(anexo.nomeArquivo) && !/[\\/]/.test(anexo.nomeOriginal))
        const linha = await cenario.db.selectFrom('anexos').select('storagePath').where('id', '=', anexo.id).executeTakeFirstOrThrow()
        assert.equal(linha.storagePath, `${piA}/${anexo.id}`)
      }
      const novos = (await definitivos(raiz)).filter((p) => !antes.has(p))
      assert.equal(novos.length, 5)
      assert.ok(novos.every((p) => /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(p)))
    })

    it('campo a mais, nome de campo errado ou dois arquivos: 422 e nada gravado', async () => {
      const antes = await definitivos(raiz)
      const casos: Parte[][] = [
        [...arquivoUnico('a.pdf', PDF), { nome: 'visivelNoPortal', conteudo: 'true' }],
        [{ nome: 'processoId', conteudo: piB }, ...arquivoUnico('a.pdf', PDF)],
        arquivoUnico('a.pdf', PDF, 'file'),
        [...arquivoUnico('a.pdf', PDF), ...arquivoUnico('b.pdf', PDF)],
        [{ nome: 'arquivo', conteudo: 'texto, sem filename' }],
      ]
      for (const partes of casos) {
        const r = await enviar(admin, `/processos/${piA}/anexos`, partes)
        assert.equal(r.status, 422, JSON.stringify(r.corpo))
        assert.equal(r.corpo.codigo, 'validacao')
      }
      assert.deepEqual(await definitivos(raiz), antes)
      assert.deepEqual(await temporarios(raiz), [])
    })

    it('corpo que não é multipart: 415', async () => {
      const r = await json(admin, 'POST', `/processos/${piA}/anexos`, { nome: 'a.pdf' })
      assert.equal(r.status, 415)
      assert.equal(r.corpo.codigo, 'tipo_conteudo_invalido')
    })

    it('id de PI inexistente: 404; mal formado: 400; nenhum byte guardado', async () => {
      const antes = await definitivos(raiz)
      const r = await enviar(admin, '/processos/00000000-0000-4000-8000-000000000000/anexos', arquivoUnico('a.pdf', PDF))
      assert.equal(r.status, 404)
      const m = await enviar(admin, '/processos/..%2F..%2Fx/anexos', arquivoUnico('a.pdf', PDF))
      assert.equal(m.status, 400)
      assert.deepEqual(await definitivos(raiz), antes)
      assert.deepEqual(await temporarios(raiz), [])
    })
  })

  describe('anexos: escopo, nome, visibilidade e exclusão', () => {
    it('anexo de outro PI: 404 em download, PATCH e DELETE (nenhum vaza, nenhum muda)', async () => {
      const { anexo } = await anexar(piA, 'a.pdf', PDF)
      assert.equal((await baixar(admin, `/processos/${piB}/anexos/${anexo.id}/download`)).statusCode, 404)
      assert.equal((await json(admin, 'PATCH', `/processos/${piB}/anexos/${anexo.id}`, { visivelNoPortal: true })).status, 404)
      assert.equal((await json(admin, 'DELETE', `/processos/${piB}/anexos/${anexo.id}`)).status, 404)
      const linha = await cenario.db.selectFrom('anexos').selectAll().where('id', '=', anexo.id).executeTakeFirstOrThrow()
      assert.equal(linha.visivelNoPortal, false)
      assert.equal(await new Armazenamento(raiz).existe(`${piA}/${anexo.id}`), true)
    })

    it('id de anexo que não é UUID (traversal): 400', async () => {
      for (const ruim of ['..', '..%2F..%2Fetc%2Fpasswd', '%2e%2e', 'x']) {
        const r = await baixar(admin, `/processos/${piA}/anexos/${ruim}/download`)
        assert.ok(r.statusCode === 400 || r.statusCode === 404, `${ruim}: ${r.statusCode}`)
      }
    })

    it('PATCH renomeia (sanitizado, extensão coerente) e muda a visibilidade com auditoria', async () => {
      const { anexo } = await anexar(piA, 'inicial.pdf', PDF)
      const base = `/processos/${piA}/anexos/${anexo.id}`
      const p1 = await json(admin, 'PATCH', base, { nomeArquivo: '../../novo nome.pdf', visivelNoPortal: true })
      assert.equal(p1.status, 200)
      let a = p1.corpo
      assert.equal(a.id, anexo.id)
      assert.equal(a.processoId, undefined, 'só o Anexo, sem o PI')
      assert.equal(a.anexos, undefined)
      assert.equal(a.nomeArquivo, 'novo nome.pdf')
      assert.equal(a.visivelNoPortal, true)
      assert.equal(a.nomeOriginal, 'inicial.pdf', 'o original não muda')
      a = (await json(admin, 'PATCH', base, { nomeArquivo: 'virou.exe' })).corpo
      assert.equal(a.nomeArquivo, 'virou.exe.pdf')
      assert.equal(a.visivelNoPortal, true, 'sem o campo, a visibilidade não muda')
      // PATCH sem mudança: 200 com o mesmo Anexo.
      assert.deepEqual((await json(admin, 'PATCH', base, {})).corpo, a)
      const auds = await auditoria('anexo.visibilidade_alterada', anexo.id)
      assert.equal(auds.length, 1)
      assert.deepEqual(auds[0]!.valorAnterior, { processoId: piA, visivelNoPortal: false })
      assert.deepEqual(auds[0]!.valorNovo, { processoId: piA, visivelNoPortal: true })
      // O arquivo em disco não muda de lugar com o nome.
      assert.equal(await new Armazenamento(raiz).existe(`${piA}/${anexo.id}`), true)
    })

    it('PATCH recusa campos do servidor e valores inválidos', async () => {
      const { anexo } = await anexar(piA, 'p.pdf', PDF)
      const base = `/processos/${piA}/anexos/${anexo.id}`
      for (const corpo of [
        { nomeOriginal: 'x' },
        { storagePath: '../x' },
        { tipoMime: 'text/html' },
        { tamanhoBytes: 1 },
        { enviadoEm: '2000-01-01' },
        { processoId: piB },
        { id: anexo.id },
      ]) {
        const r = await json(admin, 'PATCH', base, corpo)
        assert.equal(r.status, 422, JSON.stringify(corpo))
        assert.equal(r.corpo.campos[0].motivo, 'campo_nao_permitido')
      }
      assert.equal((await json(admin, 'PATCH', base, { nomeArquivo: '' })).status, 422)
      assert.equal((await json(admin, 'PATCH', base, { visivelNoPortal: 'sim' })).status, 422)
    })

    it('DELETE apaga a linha e o arquivo, audita e responde 204 sem corpo', async () => {
      const { anexo } = await anexar(piA, 'apagar.pdf', PDF)
      assert.ok(await new Armazenamento(raiz).existe(`${piA}/${anexo.id}`))
      const r = await json(admin, 'DELETE', `/processos/${piA}/anexos/${anexo.id}`)
      assert.equal(r.status, 204)
      assert.equal(r.corpo, undefined)
      const doPi = (await json(admin, 'GET', `/processos/${piA}`)).corpo
      assert.ok(!doPi.anexos.some((a: { id: string }) => a.id === anexo.id))
      assert.equal(await new Armazenamento(raiz).existe(`${piA}/${anexo.id}`), false)
      assert.equal((await cenario.db.selectFrom('anexos').select('id').where('id', '=', anexo.id).execute()).length, 0)
      assert.equal((await baixar(admin, `/processos/${piA}/anexos/${anexo.id}/download`)).statusCode, 404)
      assert.equal((await json(admin, 'DELETE', `/processos/${piA}/anexos/${anexo.id}`)).status, 404)
      assert.equal((await auditoria('anexo.excluido', anexo.id)).length, 1)
      // DELETE não aceita corpo.
      const outro = await anexar(piA, 'outro.pdf', PDF)
      assert.equal((await json(admin, 'DELETE', `/processos/${piA}/anexos/${outro.anexo.id}`, { x: 1 })).status, 422)
    })

    it('linha sem arquivo no disco: download 404 sem vazar caminho', async () => {
      const { anexo } = await anexar(piA, 'sumiu.pdf', PDF)
      await new Armazenamento(raiz).remover(`${piA}/${anexo.id}`)
      const r = await baixar(admin, `/processos/${piA}/anexos/${anexo.id}/download`)
      assert.equal(r.statusCode, 404)
      assert.ok(!r.body.includes(piA))
    })
  })

  describe('consistência entre banco e disco', () => {
    it('INSERT que falha no banco: o arquivo é removido e não sobra linha', async () => {
      // Gatilho temporário (com a role dona do schema) que recusa o anexo de teste.
      const dono = new pg.Client({ connectionString: urlBanco({ papel: 'migrador', teste: true }) })
      await dono.connect()
      try {
        await dono.query(`create function public.falha_anexo_teste() returns trigger language plpgsql as
          $$ begin if new.nome_arquivo like 'falha-teste%' then raise exception 'falha simulada'; end if; return new; end $$`)
        await dono.query('create trigger falha_anexo_teste before insert on anexos for each row execute function public.falha_anexo_teste()')
        const antes = await definitivos(raiz)
        const linhasAntes = (await cenario.db.selectFrom('anexos').select('id').where('processoId', '=', piA).execute()).length
        const r = await enviar(admin, `/processos/${piA}/anexos`, arquivoUnico('falha-teste.pdf', PDF))
        assert.equal(r.status, 500)
        assert.equal(r.corpo.codigo, 'erro_interno')
        assert.ok(!JSON.stringify(r.corpo).includes('falha simulada'))
        assert.deepEqual(await definitivos(raiz), antes, 'arquivo removido')
        assert.deepEqual(await temporarios(raiz), [])
        assert.equal((await cenario.db.selectFrom('anexos').select('id').where('processoId', '=', piA).execute()).length, linhasAntes)
      } finally {
        await dono.query('drop trigger if exists falha_anexo_teste on anexos')
        await dono.query('drop function if exists public.falha_anexo_teste()')
        await dono.end()
      }
      // Passado o defeito, o mesmo envio funciona.
      await anexar(piA, 'falha-teste.pdf', PDF)
    })

    it('falha na auditoria (mesma transação) também desfaz tudo', async () => {
      const dono = new pg.Client({ connectionString: urlBanco({ papel: 'migrador', teste: true }) })
      await dono.connect()
      try {
        await dono.query(`create function public.falha_aud_teste() returns trigger language plpgsql as
          $$ begin if new.acao = 'anexo.enviado' then raise exception 'falha simulada'; end if; return new; end $$`)
        await dono.query('create trigger falha_aud_teste before insert on auditoria for each row execute function public.falha_aud_teste()')
        const antes = await definitivos(raiz)
        const r = await enviar(admin, `/processos/${piA}/anexos`, arquivoUnico('aud.pdf', PDF))
        assert.equal(r.status, 500)
        assert.deepEqual(await definitivos(raiz), antes)
        assert.deepEqual(await temporarios(raiz), [])
      } finally {
        await dono.query('drop trigger if exists falha_aud_teste on auditoria')
        await dono.query('drop function if exists public.falha_aud_teste()')
        await dono.end()
      }
    })

    it('a pasta de temporários não acumula nada depois de recusas e de sucessos', async () => {
      assert.deepEqual(await temporarios(raiz), [])
    })
  })

  describe('imagens da empresa (logo e ícone)', () => {
    const base = '/empresa-config/imagens'

    it('sobe o logo, devolve a URL, serve a imagem inline e troca apagando a antiga', async () => {
      const antes = await json(admin, 'GET', '/empresa-config')
      const antigoLogo = antes.corpo.logoHorizontalUrl
      const r = await enviar(admin, `${base}/logo`, arquivoUnico('logo.png', png(300, 80, 500)))
      assert.equal(r.status, 200, JSON.stringify(r.corpo))
      assert.match(r.corpo.logoHorizontalUrl, /^\/api\/publico\/identidade\/logo\?v=[0-9a-f-]{36}$/)
      assert.notEqual(r.corpo.logoHorizontalUrl, antigoLogo)
      assert.equal(typeof r.corpo.nome, 'string', 'devolve a EmpresaConfig completa')

      const img = await baixar(admin, r.corpo.logoHorizontalUrl)
      assert.equal(img.statusCode, 200)
      assert.deepEqual(img.rawPayload, png(300, 80, 500))
      assert.equal(img.headers['content-type'], 'image/png')
      assert.match(String(img.headers['content-disposition']), /^inline;/)
      assert.equal(img.headers['x-content-type-options'], 'nosniff')

      const primeiro = (await definitivos(raiz)).filter((p) => p.startsWith('empresa/logo-'))
      assert.equal(primeiro.length, 1)
      // Troca por JPEG: a anterior sai do disco.
      const t = await enviar(admin, `${base}/logo`, arquivoUnico('novo.jpg', jpeg(200, 60)))
      assert.equal(t.status, 200)
      const depois = (await definitivos(raiz)).filter((p) => p.startsWith('empresa/logo-'))
      assert.equal(depois.length, 1)
      assert.notEqual(depois[0], primeiro[0])
      assert.equal((await baixar(admin, t.corpo.logoHorizontalUrl)).headers['content-type'], 'image/jpeg')
      assert.equal((await auditoria('empresa_config.imagem_alterada')).length >= 2, true)
    })

    it('ícone em WebP; GET /empresa-config traz as duas URLs; DELETE apaga arquivo e URL', async () => {
      await enviar(admin, `${base}/logo`, arquivoUnico('l.png', png(10, 10)))
      const i = await enviar(admin, `${base}/icone`, arquivoUnico('i.webp', webp(64, 64)))
      assert.equal(i.status, 200)
      assert.match(i.corpo.iconeUrl, /\/identidade\/icone\?v=/)
      const cfg = (await json(admin, 'GET', '/empresa-config')).corpo
      assert.ok(cfg.logoHorizontalUrl && cfg.iconeUrl)
      assert.equal((await baixar(admin, cfg.iconeUrl)).headers['content-type'], 'image/webp')

      const d = await json(admin, 'DELETE', `${base}/icone`)
      assert.equal(d.status, 200)
      assert.equal(d.corpo.iconeUrl, undefined)
      assert.ok(d.corpo.logoHorizontalUrl)
      assert.equal((await definitivos(raiz)).filter((p) => p.startsWith('empresa/icone-')).length, 0)
      assert.equal((await baixar(new Cliente(app), '/api/publico/identidade/icone')).statusCode, 404)
      assert.equal((await json(admin, 'DELETE', `${base}/icone`)).status, 200, 'apagar de novo é inofensivo')
      assert.equal((await auditoria('empresa_config.imagem_removida')).length >= 1, true)
    })

    it('recusa SVG, HTML, PDF e lixo (mesmo com nome e Content-Type de imagem)', async () => {
      const antes = await definitivos(raiz)
      for (const [nome, conteudo] of [
        ['logo.svg', SVG],
        ['logo.png', SVG],
        ['logo.png', HTML],
        ['logo.png', PDF],
        ['logo.png', EXE],
        ['logo.png', XLSX],
        ['logo.png', Buffer.from('nada')],
      ] as const) {
        const r = await enviar(admin, `${base}/logo`, [{ nome: 'arquivo', arquivo: nome, tipo: 'image/png', conteudo }])
        assert.equal(r.status, 422, nome)
        assert.equal(r.corpo.campos[0].motivo, 'tipo_nao_permitido', nome)
      }
      assert.deepEqual(await definitivos(raiz), antes)
      assert.deepEqual(await temporarios(raiz), [])
    })

    it('recusa imagem grande demais em bytes ou em pixels, e cabeçalho truncado', async () => {
      const antes = await definitivos(raiz)
      const casos: [Buffer, string, string][] = [
        [png(10, 10, 2 * MB), 'logo', 'acima_do_maximo'],
        [png(5000, 100), 'logo', 'acima_do_maximo'],
        [png(100, 5000), 'logo', 'acima_do_maximo'],
        [png(2000, 2000), 'icone', 'acima_do_maximo'],
        [jpeg(9000, 10), 'logo', 'acima_do_maximo'],
        [webp(5000, 10), 'logo', 'acima_do_maximo'],
        [png(0, 0), 'logo', 'acima_do_maximo'],
        [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]), 'logo', 'imagem_invalida'],
      ]
      for (const [conteudo, tipo, motivo] of casos) {
        const r = await enviar(admin, `${base}/${tipo}`, arquivoUnico('i.png', conteudo))
        assert.equal(r.status, 422, motivo)
        if (conteudo.length > 2 * MB) assert.equal(r.corpo.campos[0].motivo, motivo)
        else assert.ok(['acima_do_maximo', 'imagem_invalida'].includes(r.corpo.campos[0].motivo))
      }
      assert.deepEqual(await definitivos(raiz), antes)
      assert.deepEqual(await temporarios(raiz), [])
    })

    it('tipo de imagem desconhecido na rota: 404; campo a mais: 422', async () => {
      assert.equal((await enviar(admin, `${base}/favicon`, arquivoUnico('i.png', png()))).status, 404)
      assert.equal((await enviar(admin, `${base}/..%2Fx`, arquivoUnico('i.png', png()))).status, 404)
      assert.equal((await baixar(new Cliente(app), '/api/publico/identidade/favicon')).statusCode, 404)
      const r = await enviar(admin, `${base}/logo`, [...arquivoUnico('i.png', png()), { nome: 'caminho', conteudo: '../x' }])
      assert.equal(r.status, 422)
    })

    it('PATCH /empresa-config continua sem aceitar a URL da imagem', async () => {
      const r = await json(admin, 'PATCH', '/empresa-config', { logoHorizontalUrl: '/x', iconeUrl: '/y' })
      assert.equal(r.status, 422)
    })

    it('o arquivo da imagem some do disco ao apagar; o que sobra são só os do teste', async () => {
      await json(admin, 'DELETE', `${base}/logo`)
      assert.equal((await definitivos(raiz)).filter((p) => p.startsWith('empresa/')).length, 0)
    })
  })

  describe('identidade pública (logo e ícone na tela de login)', () => {
    const base = '/empresa-config/imagens'
    const publico = (url: string, headers: Record<string, string> = {}) =>
      app.inject({ method: 'GET', url, headers, remoteAddress: new Cliente(app).ip })

    it('sem sessão: 404 sem imagem, 200 com imagem (só os bytes e cabeçalhos de arquivo)', async () => {
      await json(admin, 'DELETE', `${base}/logo`)
      const vazio = await publico('/api/publico/identidade/logo')
      assert.equal(vazio.statusCode, 404)
      assert.equal(vazio.json().codigo, 'nao_encontrado')

      const sobe = await enviar(admin, `${base}/logo`, arquivoUnico('l.png', png(40, 20, 100)))
      assert.equal(sobe.status, 200)
      const url: string = sobe.corpo.logoHorizontalUrl
      const r = await publico(url)
      assert.equal(r.statusCode, 200)
      assert.deepEqual(r.rawPayload, png(40, 20, 100))
      assert.equal(r.headers['content-type'], 'image/png')
      assert.equal(r.headers['x-content-type-options'], 'nosniff')
      assert.match(String(r.headers['content-security-policy']), /default-src 'none'/)
      assert.match(String(r.headers['content-disposition']), /^inline;/)
      assert.equal(r.headers['cache-control'], 'public, max-age=31536000, immutable')
      assert.equal(r.headers['set-cookie'], undefined)

      // Sem `v` (ou com `v` velho): revalida com ETag e responde 304 quando nada mudou.
      const semV = await publico('/api/publico/identidade/logo')
      assert.equal(semV.statusCode, 200)
      assert.equal(semV.headers['cache-control'], 'public, no-cache')
      const etag = String(semV.headers.etag)
      assert.equal((await publico('/api/publico/identidade/logo', { 'if-none-match': etag })).statusCode, 304)
      const velho = await publico('/api/publico/identidade/logo?v=00000000-0000-4000-8000-000000000000')
      assert.equal(velho.headers['cache-control'], 'public, no-cache')
      assert.equal((await publico('/api/publico/identidade/logo?v=../../x')).statusCode, 200)
    })

    it('só logo e ícone: qualquer outro nome ou caminho é 404; nada além disso é público', async () => {
      for (const u of ['/api/publico/identidade/favicon', '/api/publico/identidade/..%2Fanexos']) {
        assert.equal((await publico(u)).statusCode, 404, u)
      }
      // Fora das duas rotas declaradas públicas, vale o negado por padrão (401 sem sessão).
      for (const u of ['/api/publico/identidade', '/api/publico/empresa-config', '/api/publico/identidade/logo/x']) {
        assert.equal((await publico(u)).statusCode, 401, u)
      }
      // A rota antiga, com sessão, deixou de existir; os dados da empresa continuam protegidos.
      assert.equal((await publico('/api/interno/empresa-config/imagens/logo')).statusCode, 401)
      assert.equal((await publico('/api/interno/empresa-config')).statusCode, 401)
      assert.equal((await baixar(admin, `${base}/logo`)).statusCode, 404)
    })

    it('escrita continua autenticada e a rota pública não aceita mutação', async () => {
      const c = new Cliente(app)
      assert.equal((await enviar(c, `${base}/logo`, arquivoUnico('a.png', png()))).status, 401)
      assert.equal((await json(c, 'DELETE', `${base}/logo`)).status, 401)
      for (const metodo of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
        const r = await app.inject({ method: metodo, url: '/api/publico/identidade/logo', headers: { origin: ORIGEM }, payload: {}, remoteAddress: c.ip })
        assert.ok([401, 404, 405].includes(r.statusCode), `${metodo}: ${r.statusCode}`)
      }
      await json(admin, 'DELETE', `${base}/logo`)
    })
  })

  describe('configuração de tipos de anexo (administração)', () => {
    const URL = '/configuracao-anexos'
    const TODOS = ['pdf', 'png', 'jpeg', 'webp', 'xlsx', 'docx', 'xls', 'csv', 'xml']

    after(async () => {
      await json(admin, 'POST', `${URL}/restaurar-padrao`)
    })

    it('padrão: todo o catálogo e 25 MB; qualquer usuário vê os tipos aceitos', async () => {
      await json(admin, 'POST', `${URL}/restaurar-padrao`)
      const c = (await json(admin, 'GET', URL)).corpo
      assert.deepEqual(c.tiposPermitidos, TODOS)
      assert.equal(c.tamanhoMaximoMb, 25)
      assert.equal(c.tetoMb, 25)
      assert.deepEqual(c.catalogo.map((t: { chave: string }) => t.chave), TODOS)
      assert.deepEqual(Object.keys(c.catalogo[0]).sort(), ['chave', 'extensoes', 'mime', 'rotulo'])
      const aceitos = (await json(dev, 'GET', '/anexos/tipos-aceitos')).corpo
      assert.deepEqual(aceitos.tipos.map((t: { chave: string }) => t.chave), TODOS)
      assert.equal(aceitos.tamanhoMaximoBytes, 25 * MB)
      assert.equal(aceitos.tamanhoMaximoMb, 25)
    })

    it('desenvolvedor: 403 em leitura, escrita e restaurar; nada muda', async () => {
      assert.equal((await json(dev, 'GET', URL)).status, 403)
      assert.equal((await json(dev, 'PUT', URL, { tiposPermitidos: ['pdf'], tamanhoMaximoMb: 5 })).status, 403)
      assert.equal((await json(dev, 'POST', `${URL}/restaurar-padrao`)).status, 403)
      assert.deepEqual((await json(admin, 'GET', URL)).corpo.tiposPermitidos, TODOS)
    })

    it('admin restringe: upload de tipo desabilitado é recusado na hora, o permitido segue, o download antigo também', async () => {
      const { anexo: antigo } = await anexar(piA, 'antes.xml', XML)
      const antesAud = (await auditoria('configuracao_anexos.atualizada')).length
      const r = await json(admin, 'PUT', URL, { tiposPermitidos: ['xlsx', 'pdf'], tamanhoMaximoMb: 5 })
      assert.equal(r.status, 200, JSON.stringify(r.corpo))
      assert.deepEqual(r.corpo.tiposPermitidos, ['pdf', 'xlsx'], 'na ordem do catálogo')
      assert.equal(r.corpo.tamanhoMaximoMb, 5)
      assert.ok(r.corpo.atualizadoEm && r.corpo.atualizadoPor)

      await recusaUpload('a.xml', XML, 422, 'tipo_nao_permitido')
      await recusaUpload('a.png', png(), 422, 'tipo_nao_permitido')
      await recusaUpload('a.csv', CSV, 422, 'tipo_nao_permitido')
      await anexar(piA, 'ok.pdf', PDF)
      await anexar(piA, 'ok.xlsx', XLSX)
      assert.equal((await baixar(admin, `/processos/${piA}/anexos/${antigo.id}/download`)).statusCode, 200)
      // O limite de tamanho também vale já na próxima requisição.
      await recusaUpload('seis.pdf', Buffer.concat([PDF, Buffer.alloc(6 * MB, 0x20)]), 422, 'acima_do_maximo')
      await anexar(piA, 'cinco.pdf', Buffer.concat([PDF, Buffer.alloc(5 * MB - PDF.length, 0x20)]))

      const aceitos = (await json(dev, 'GET', '/anexos/tipos-aceitos')).corpo
      assert.deepEqual(aceitos.tipos.map((t: { chave: string }) => t.chave), ['pdf', 'xlsx'])
      assert.equal(aceitos.tamanhoMaximoBytes, 5 * MB)

      const auds = await auditoria('configuracao_anexos.atualizada')
      assert.equal(auds.length, antesAud + 1)
      const ultima = auds[auds.length - 1]!
      assert.deepEqual(ultima.valorNovo, { tiposPermitidos: ['pdf', 'xlsx'], tamanhoMaximoMb: 5 })
      assert.deepEqual(ultima.valorAnterior, { tiposPermitidos: TODOS, tamanhoMaximoMb: 25 })
      // Repetir o mesmo valor não audita de novo.
      await json(admin, 'PUT', URL, { tiposPermitidos: ['pdf', 'xlsx'], tamanhoMaximoMb: 5 })
      assert.equal((await auditoria('configuracao_anexos.atualizada')).length, antesAud + 1)

      // Restaurar o padrão libera tudo de novo.
      assert.equal((await json(admin, 'POST', `${URL}/restaurar-padrao`)).status, 200)
      await anexar(piA, 'volta.xml', XML)
    })

    it('a configuração não desliga a validação pelo conteúdo nem libera o que está fora do catálogo', async () => {
      await json(admin, 'PUT', URL, { tiposPermitidos: TODOS, tamanhoMaximoMb: 25 })
      await recusaUpload('x.svg', SVG, 422, 'tipo_nao_permitido')
      await recusaUpload('x.html', HTML, 422, 'tipo_nao_permitido')
      await recusaUpload('x.pdf', EXE, 422, 'tipo_nao_permitido')
      await recusaUpload('x.xlsx', XLSM, 422, 'tipo_nao_permitido')
      await recusaUpload('x.zip', zip(['[Content_Types].xml']), 422, 'tipo_nao_permitido')
    })

    it('corpo inválido: 422 (tipo fora do catálogo, vazio, repetido, acima do teto, campo a mais)', async () => {
      const recusa = async (corpo: unknown, campo: string) => {
        const r = await json(admin, 'PUT', URL, corpo)
        assert.equal(r.status, 422, JSON.stringify(corpo))
        assert.equal(r.corpo.codigo, 'validacao')
        assert.ok(r.corpo.campos.some((x: { campo: string }) => x.campo.startsWith(campo)), JSON.stringify(r.corpo))
      }
      await recusa({ tiposPermitidos: ['pdf', 'svg'], tamanhoMaximoMb: 5 }, 'tiposPermitidos')
      await recusa({ tiposPermitidos: ['html'], tamanhoMaximoMb: 5 }, 'tiposPermitidos')
      await recusa({ tiposPermitidos: ['exe', 'zip', 'doc', 'txt'], tamanhoMaximoMb: 5 }, 'tiposPermitidos')
      await recusa({ tiposPermitidos: [], tamanhoMaximoMb: 5 }, 'tiposPermitidos')
      await recusa({ tiposPermitidos: ['pdf', 'pdf'], tamanhoMaximoMb: 5 }, 'tiposPermitidos')
      await recusa({ tiposPermitidos: 'pdf', tamanhoMaximoMb: 5 }, 'tiposPermitidos')
      await recusa({ tiposPermitidos: ['pdf'], tamanhoMaximoMb: 26 }, 'tamanhoMaximoMb')
      await recusa({ tiposPermitidos: ['pdf'], tamanhoMaximoMb: 0 }, 'tamanhoMaximoMb')
      await recusa({ tiposPermitidos: ['pdf'], tamanhoMaximoMb: 1.5 }, 'tamanhoMaximoMb')
      await recusa({ tiposPermitidos: ['pdf'] }, 'tamanhoMaximoMb')
      await recusa({ tiposPermitidos: ['pdf'], tamanhoMaximoMb: 5, mimes: ['text/html'] }, 'mimes')
      await recusa({ tiposPermitidos: ['pdf'], tamanhoMaximoMb: 5, atualizadoPor: 'x' }, 'atualizadoPor')
      assert.deepEqual((await json(admin, 'GET', URL)).corpo.tiposPermitidos, TODOS, 'nada foi gravado')
    })

    it('escrita só com Origin conhecida; o banco recusa chave fora do catálogo', async () => {
      const r = await app.inject({
        method: 'PUT',
        url: `${BASE}${URL}`,
        headers: { cookie: [...admin.cookies].map(([k, v]) => `${k}=${v}`).join('; '), origin: 'https://atacante.exemplo' },
        payload: { tiposPermitidos: ['pdf'], tamanhoMaximoMb: 5 },
        remoteAddress: admin.ip,
      })
      assert.equal(r.statusCode, 403)
      await assert.rejects(
        cenario.db.updateTable('configuracaoAnexos').set({ tiposPermitidos: ['pdf', 'svg'] }).execute(),
        (e: { code?: string }) => e.code === '23514',
      )
    })
  })
})
