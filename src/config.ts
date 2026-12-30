import { isAbsolute } from 'node:path'
import { z } from 'zod'
import type { ConfigSmtp } from './auth/email.js'

const booleano = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1')

const origem = z.string().refine((v) => {
  try {
    const u = new URL(v)
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin === v
  } catch {
    return false
  }
}, 'origem inválida')

const esquema = z.object({
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('warn'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /** Segredo do Better Auth (cifra o segredo TOTP e assina cookies). */
  BETTER_AUTH_SECRET: z.string().min(32),
  /** Origem pública do app (front e API na mesma origem). Base dos links de e-mail. */
  URL_PUBLICA: origem.default('http://localhost:5173'),
  /** Outras origens aceitas em escritas (header Origin), separadas por vírgula. */
  ORIGENS_PERMITIDAS: z
    .string()
    .default('')
    .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(origem)),
  /** Confia em X-Forwarded-For (só atrás do Caddy; nunca com a API exposta). */
  TRUST_PROXY: booleano.default(false),
  /** Cookie `__Host-` + Secure. Desligar só em HTTP puro que não seja localhost. */
  COOKIE_SEGURO: booleano.default(true),
  /** Pasta (ignorada pelo git) onde o e-mail é gravado enquanto não há SMTP. */
  EMAIL_DEV_DIR: z.string().min(1).default('tmp/emails'),
  /**
   * SMTP (Google Workspace: smtp.gmail.com, 587 STARTTLS). Tudo ou nada; obrigatório em
   * produção. Em desenvolvimento, se definido, substitui a gravação em `tmp/emails`.
   * Nunca texto puro: não existe opção para desligar o TLS.
   */
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  SMTP_USUARIO: z.string().min(1).optional(),
  /** Senha de app do Google. Só no .env do servidor. */
  SMTP_SENHA: z.string().min(1).optional(),
  SMTP_REMETENTE_NOME: z.string().min(1).max(100).regex(/^[^\x00-\x1f\x7f<>"]+$/).optional(),
  SMTP_REMETENTE_ENDERECO: z.string().min(3).max(254).regex(/^[^\s<>(),;:"\\[\]]+@[^\s<>(),;:"\\[\]]+\.[A-Za-z]{2,}$/).optional(),
  /** `starttls` (padrão; porta 587) ou `implicito` (porta 465). */
  SMTP_MODO_TLS: z.enum(['starttls', 'implicito']).optional(),
  /**
   * Raiz dos arquivos (anexos, logo e ícone): fora do repositório e de qualquer
   * pasta servida. Em produção, caminho absoluto obrigatório (`/srv/netuno/anexos`);
   * em desenvolvimento o padrão é `tmp/armazenamento`, ignorada pelo git.
   */
  ARMAZENAMENTO_DIR: z.string().min(1).default('tmp/armazenamento'),
}).superRefine((c, ctx) => {
  const smtp = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USUARIO', 'SMTP_SENHA', 'SMTP_REMETENTE_NOME', 'SMTP_REMETENTE_ENDERECO'] as const
  const definidas = smtp.filter((k) => c[k] !== undefined)
  if (c.NODE_ENV === 'production' || definidas.length > 0 || c.SMTP_MODO_TLS) {
    for (const k of smtp) {
      if (c[k] === undefined) ctx.addIssue({ code: 'custom', path: [k], message: 'obrigatória' })
    }
  }
  if (c.SMTP_PORT !== undefined && c.SMTP_MODO_TLS === undefined && c.SMTP_PORT !== 587 && c.SMTP_PORT !== 465) {
    ctx.addIssue({ code: 'custom', path: ['SMTP_MODO_TLS'], message: 'defina o modo TLS para esta porta' })
  }
  if (c.NODE_ENV === 'production' && !isAbsolute(c.ARMAZENAMENTO_DIR)) {
    ctx.addIssue({ code: 'custom', path: ['ARMAZENAMENTO_DIR'], message: 'caminho absoluto obrigatório em produção' })
  }
})

export type ConfigServidor = z.infer<typeof esquema>

/** Configuração SMTP completa, ou `null` se não definida (a validação garante tudo ou nada). */
export function smtpDaConfig(c: ConfigServidor): ConfigSmtp | null {
  if (!c.SMTP_HOST || !c.SMTP_PORT || !c.SMTP_USUARIO || !c.SMTP_SENHA || !c.SMTP_REMETENTE_NOME || !c.SMTP_REMETENTE_ENDERECO) return null
  return {
    host: c.SMTP_HOST,
    port: c.SMTP_PORT,
    usuario: c.SMTP_USUARIO,
    senha: c.SMTP_SENHA,
    remetenteNome: c.SMTP_REMETENTE_NOME,
    remetenteEndereco: c.SMTP_REMETENTE_ENDERECO,
    modoTls: c.SMTP_MODO_TLS ?? (c.SMTP_PORT === 465 ? 'implicito' : 'starttls'),
  }
}

/** Lê só o que o servidor precisa. As variáveis do banco ficam em `banco/url.ts`. */
export function lerConfig(env: NodeJS.ProcessEnv = process.env): ConfigServidor {
  // Variável SMTP_* vazia (como no .env.example) vale "não definida".
  const limpo = Object.fromEntries(Object.entries(env).filter(([k, v]) => !(k.startsWith('SMTP_') && v === '')))
  const resultado = esquema.safeParse(limpo)
  if (!resultado.success) {
    // Só os nomes das variáveis: nunca os valores.
    const nomes = [...new Set(resultado.error.issues.map((i) => String(i.path[0])))]
    throw new Error(`Configuração inválida: ${nomes.join(', ')}`)
  }
  return resultado.data
}
