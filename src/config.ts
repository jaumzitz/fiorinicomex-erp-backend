import { isAbsolute } from 'node:path'
import { z } from 'zod'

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
   * Raiz dos arquivos (anexos, logo e ícone): fora do repositório e de qualquer
   * pasta servida. Em produção, caminho absoluto obrigatório (`/srv/netuno/anexos`);
   * em desenvolvimento o padrão é `tmp/armazenamento`, ignorada pelo git.
   */
  ARMAZENAMENTO_DIR: z.string().min(1).default('tmp/armazenamento'),
}).superRefine((c, ctx) => {
  if (c.NODE_ENV === 'production' && !isAbsolute(c.ARMAZENAMENTO_DIR)) {
    ctx.addIssue({ code: 'custom', path: ['ARMAZENAMENTO_DIR'], message: 'caminho absoluto obrigatório em produção' })
  }
})

export type ConfigServidor = z.infer<typeof esquema>

/** Lê só o que o servidor precisa. As variáveis do banco ficam em `banco/url.ts`. */
export function lerConfig(env: NodeJS.ProcessEnv = process.env): ConfigServidor {
  const resultado = esquema.safeParse(env)
  if (!resultado.success) {
    // Só os nomes das variáveis: nunca os valores.
    const nomes = [...new Set(resultado.error.issues.map((i) => String(i.path[0])))]
    throw new Error(`Configuração inválida: ${nomes.join(', ')}`)
  }
  return resultado.data
}
