import { z } from 'zod'

const esquema = z.object({
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('warn'),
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
