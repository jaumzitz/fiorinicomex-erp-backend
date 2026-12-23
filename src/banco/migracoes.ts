import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { urlBanco } from './url.js'

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const cliDbmate = path.join(raiz, 'node_modules', 'dbmate', 'dist', 'cli.js')

export const dirMigracoes = path.join(raiz, 'db', 'migrations')

/**
 * Roda o dbmate como `netuno_migrador`. A URL (com a senha) vai por variável
 * de ambiente do processo filho, nunca na linha de comando.
 * Usa `migrate`, não `up`: o banco é criado pelo script de preparação e o
 * migrador não tem (nem deve ter) CREATEDB.
 */
export function executarDbmate(
  comando: 'migrate' | 'rollback' | 'status' | 'new',
  opcoes: { teste?: boolean; extra?: string[]; saida?: 'herdar' | 'capturar' } = {},
) {
  const env = { ...process.env, DATABASE_URL: urlBanco({ papel: 'migrador', teste: opcoes.teste }) }
  const resultado = spawnSync(
    process.execPath,
    [cliDbmate, '--migrations-dir', dirMigracoes, '--no-dump-schema', comando, ...(opcoes.extra ?? [])],
    { env, encoding: 'utf8', stdio: opcoes.saida === 'capturar' ? 'pipe' : 'inherit' },
  )
  if (resultado.error) throw new Error('Não foi possível executar o dbmate.')
  return { status: resultado.status ?? 1, saida: `${resultado.stdout ?? ''}${resultado.stderr ?? ''}` }
}
