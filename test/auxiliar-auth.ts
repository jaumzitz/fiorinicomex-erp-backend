// Ferramentas dos testes de autenticação: app real contra o banco de teste.
import { createHmac, randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { criarApp } from '../src/app.js'
import { criarAuth } from '../src/auth/auth.js'
import type { EmailParaEnviar, EnviarEmail } from '../src/auth/email.js'
import { TentativasLogin } from '../src/auth/tentativas.js'
import { criarUsuarioInterno } from '../src/auth/usuarios.js'
import { bancoResponde, criarBanco } from '../src/banco/conexao.js'
import { executarDbmate } from '../src/banco/migracoes.js'
import { nomeDoBanco, senhaConfigurada, urlBanco } from '../src/banco/url.js'

export const ORIGEM = 'http://localhost:5173'
export const SENHA = 'uma-senha-bem-longa-123'
export const prontoParaBanco = (['migrador', 'app', 'portal'] as const).every((p) => senhaConfigurada(p))
export const motivoPular = prontoParaBanco ? false : 'defina as três senhas no .env (banco de teste)'

let contadorIp = 10
/** IP único por teste: o limite de tentativas do Better Auth é por IP. */
export const novoIp = () => `10.20.${Math.floor(contadorIp / 250)}.${(contadorIp++ % 250) + 1}`

export function criarCenario(opcoes: { enviarEmail?: EnviarEmail } = {}) {
  if (!/_test$/.test(nomeDoBanco({ teste: true }))) throw new Error('Banco de teste inesperado.')
  executarDbmate('migrate', { teste: true, saida: 'capturar' })
  const db = criarBanco({ url: urlBanco({ papel: 'app', teste: true }), max: 4 })
  const emails: EmailParaEnviar[] = []
  // Pasta própria no temporário do sistema: fora do repositório e apagada ao fechar o app.
  const armazenamentoDir = mkdtempSync(join(tmpdir(), 'netuno-teste-'))
  const config = {
    BETTER_AUTH_SECRET: randomBytes(32).toString('base64url'),
    URL_PUBLICA: ORIGEM,
    ORIGENS_PERMITIDAS: [] as string[],
    COOKIE_SEGURO: true,
  }
  const auth = criarAuth({ db, config, enviarEmail: opcoes.enviarEmail ?? (async (e) => void emails.push(e)) })
  const tentativas = new TentativasLogin()
  return {
    db,
    auth,
    emails,
    tentativas,
    armazenamentoDir,
    async app(): Promise<FastifyInstance> {
      const app = await criarApp({
        bancoOk: () => bancoResponde(db),
        logLevel: 'silent',
        auth: { db, auth, urlPublica: ORIGEM, origensPermitidas: [], tentativas, enviarEmail: opcoes.enviarEmail ?? (async (e) => void emails.push(e)), armazenamentoDir },
      })
      app.addHook('onClose', () => rm(armazenamentoDir, { recursive: true, force: true }))
      return app
    },
    async criarUsuario(papel: 'admin' | 'desenvolvedor' = 'admin') {
      const email = `teste-${randomBytes(6).toString('hex')}@exemplo.com.br`
      const { id } = await criarUsuarioInterno(db, auth, { nome: 'Pessoa de Teste', email, senha: SENHA }, papel)
      return { id, email }
    },
  }
}

/** Jar de cookies mínimo: guarda o último valor de cada nome; valor vazio apaga. */
export class Cliente {
  readonly cookies = new Map<string, string>()
  readonly ip: string
  ultimoSetCookie: string[] = []

  private readonly app: FastifyInstance

  constructor(app: FastifyInstance, ip = novoIp()) {
    this.app = app
    this.ip = ip
  }

  async requisitar(metodo: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, corpo?: unknown, opcoes: { origem?: string | null; ip?: string } = {}) {
    const headers: Record<string, string> = {}
    if (this.cookies.size) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    const origem = opcoes.origem === undefined ? ORIGEM : opcoes.origem
    if (origem) headers.origin = origem
    if (corpo !== undefined) headers['content-type'] = 'application/json'
    const r = await this.app.inject({
      method: metodo,
      url,
      headers,
      remoteAddress: opcoes.ip ?? this.ip,
      payload: corpo === undefined ? undefined : JSON.stringify(corpo),
    })
    const sc = r.headers['set-cookie']
    this.ultimoSetCookie = sc === undefined ? [] : Array.isArray(sc) ? sc : [sc]
    for (const linha of this.ultimoSetCookie) {
      const [par = ''] = linha.split(';')
      const i = par.indexOf('=')
      const nome = par.slice(0, i)
      const valor = par.slice(i + 1)
      if (valor === '' || /max-age=0/i.test(linha)) this.cookies.delete(nome)
      else this.cookies.set(nome, valor)
    }
    return r
  }

  post(url: string, corpo: unknown = {}, opcoes?: { origem?: string | null; ip?: string }) {
    return this.requisitar('POST', url, corpo, opcoes)
  }

  get(url: string) {
    return this.requisitar('GET', url)
  }

  put(url: string, corpo: unknown = {}, opcoes?: { origem?: string | null; ip?: string }) {
    return this.requisitar('PUT', url, corpo, opcoes)
  }

  patch(url: string, corpo: unknown = {}, opcoes?: { origem?: string | null; ip?: string }) {
    return this.requisitar('PATCH', url, corpo, opcoes)
  }

  delete(url: string, opcoes?: { origem?: string | null; ip?: string }) {
    return this.requisitar('DELETE', url, undefined, opcoes)
  }
}

// ---------- TOTP (RFC 6238) para os testes ----------

function base32(s: string): Buffer {
  const alfabeto = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const c of s.replace(/=+$/, '').toUpperCase()) bits += alfabeto.indexOf(c).toString(2).padStart(5, '0')
  const bytes: number[] = []
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2))
  return Buffer.from(bytes)
}

export function codigoTotp(totpURI: string, agora = Date.now()): string {
  const segredo = new URL(totpURI).searchParams.get('secret')!
  const contador = Buffer.alloc(8)
  contador.writeBigUInt64BE(BigInt(Math.floor(agora / 30000)))
  const h = createHmac('sha1', base32(segredo)).update(contador).digest()
  const o = h[h.length - 1]! & 0xf
  const n = ((h[o]! & 0x7f) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!
  return String(n % 1_000_000).padStart(6, '0')
}

/** Entra e cadastra o TOTP, como o front faz no primeiro acesso. Devolve o URI e os códigos de recuperação. */
export async function entrarComTotp(c: Cliente, email: string, senha = SENHA) {
  const e = await c.post('/api/auth/sign-in/email', { email, password: senha })
  if (e.statusCode !== 200) throw new Error(`sign-in ${e.statusCode}`)
  const h = await c.post('/api/auth/two-factor/enable', { password: senha })
  if (h.statusCode !== 200) throw new Error(`enable ${h.statusCode}`)
  const { totpURI, backupCodes } = h.json() as { totpURI: string; backupCodes: string[] }
  const v = await c.post('/api/auth/two-factor/verify-totp', { code: codigoTotp(totpURI) })
  if (v.statusCode !== 200) throw new Error(`verify ${v.statusCode}`)
  return { totpURI, backupCodes }
}
