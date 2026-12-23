// Monta a URL de conexão a partir de variáveis separadas, com a senha
// codificada. A senha nunca vai para mensagem de erro.

export type PapelBanco = 'migrador' | 'app' | 'portal'

const PAPEIS: Record<PapelBanco, { usuario: string; variavelSenha: string }> = {
  migrador: { usuario: 'netuno_migrador', variavelSenha: 'NETUNO_MIGRADOR_SENHA' },
  app: { usuario: 'netuno_app', variavelSenha: 'NETUNO_APP_SENHA' },
  portal: { usuario: 'netuno_portal_leitura', variavelSenha: 'NETUNO_PORTAL_SENHA' },
}

export interface OpcoesUrl {
  papel: PapelBanco
  /** Usa `DB_NOME_TESTE` (netuno_test) em vez de `DB_NOME` (netuno_dev). */
  teste?: boolean
  env?: NodeJS.ProcessEnv
}

export function nomeDoBanco({ teste, env = process.env }: Pick<OpcoesUrl, 'teste' | 'env'>): string {
  const nome = teste ? (env.DB_NOME_TESTE ?? 'netuno_test') : (env.DB_NOME ?? 'netuno_dev')
  if (!/^[a-z_][a-z0-9_]*$/.test(nome)) throw new Error('Nome de banco inválido no .env.')
  return nome
}

export function senhaConfigurada(papel: PapelBanco, env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env[PAPEIS[papel].variavelSenha])
}

export function urlBanco({ papel, teste = false, env = process.env }: OpcoesUrl): string {
  const { usuario, variavelSenha } = PAPEIS[papel]
  const senha = env[variavelSenha]
  if (!senha) throw new Error(`Defina ${variavelSenha} no .env.`)
  const host = env.DB_HOST ?? 'localhost'
  const porta = env.DB_PORT ?? '5432'
  if (!/^\d{1,5}$/.test(porta)) throw new Error('DB_PORT inválida no .env.')
  const nome = nomeDoBanco({ teste, env })
  // O dbmate (lib/pq) exige SSL por padrão; o PostgreSQL local do Windows não
  // o habilita. Em desenvolvimento usa-se `disable`; em produção defina
  // DB_SSLMODE (ex.: `require`) se o banco não estiver na mesma máquina/rede.
  const sslmode = env.DB_SSLMODE ?? 'disable'
  if (!/^(disable|allow|prefer|require|verify-ca|verify-full)$/.test(sslmode)) {
    throw new Error('DB_SSLMODE inválido no .env.')
  }
  return `postgres://${usuario}:${encodeURIComponent(senha)}@${host}:${porta}/${nome}?sslmode=${sslmode}`
}
