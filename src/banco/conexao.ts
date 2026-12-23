import { CamelCasePlugin, Kysely, PostgresDialect, sql, type Generated } from 'kysely'
import pg from 'pg'

export type PapelUsuario = 'admin' | 'desenvolvedor'

/**
 * Tipos das tabelas usadas pelo código. O `CamelCasePlugin` converte para o
 * `snake_case` do banco. Tabelas do domínio entram a partir da Etapa 3; as
 * `auth*` são do Better Auth (que acessa por conta própria).
 */
export interface Banco {
  usuarios: {
    id: Generated<string>
    nome: string
    email: string
    cargo: string | null
    criadoEm: Generated<Date>
    ativo: Generated<boolean>
    authId: string | null
    papel: Generated<PapelUsuario>
  }
  auditoria: {
    id: Generated<string>
    criadoEm: Generated<Date>
    usuarioId: string | null
    grupo: PapelUsuario | null
    acao: string
    entidade: string
    entidadeId: string | null
    valorAnterior: string | null
    valorNovo: string | null
    ipTruncado: string | null
  }
}

// `date` do Postgres chega como string 'YYYY-MM-DD', sem passar por Date (que
// aplicaria o fuso do servidor e deslocaria o dia).
const OID_DATE = 1082
const tipos = {
  getTypeParser: ((oid: number, formato?: 'text' | 'binary') =>
    oid === OID_DATE ? (valor: string) => valor : pg.types.getTypeParser(oid, formato as 'text')) as typeof pg.types.getTypeParser,
}

export interface OpcoesConexao {
  url: string
  max?: number
  /** Chamado sem detalhes do erro (a mensagem pode trazer host e usuário). */
  aoFalhar?: () => void
}

export function criarBanco({ url, max = 10, aoFalhar }: OpcoesConexao): Kysely<Banco> {
  const pool = new pg.Pool({
    connectionString: url,
    max,
    connectionTimeoutMillis: 3_000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 15_000,
    application_name: 'netuno-api',
    types: tipos,
  })
  // Sem este ouvinte, uma queda de conexão ociosa derruba o processo.
  pool.on('error', () => aoFalhar?.())
  return new Kysely<Banco>({
    dialect: new PostgresDialect({ pool }),
    // `maintainNestedObjectKeys`: não renomeia chaves dentro de jsonb.
    plugins: [new CamelCasePlugin({ maintainNestedObjectKeys: true })],
  })
}

export async function bancoResponde(db: Kysely<Banco>): Promise<boolean> {
  try {
    await sql`select 1`.execute(db)
    return true
  } catch {
    return false
  }
}
