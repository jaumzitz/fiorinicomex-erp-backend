// Número do PI: sequence `pi_numero_seq` (o gatilho de `processos` chama `nextval`).
// Mudar o próximo número passa pela função `definir_proximo_numero_pi`, que confere
// e trava no banco; `netuno_app` não tem UPDATE na sequence.
import { sql, type Kysely } from 'kysely'
import type { Banco } from './conexao.js'

export const NUMERO_PI_MAXIMO = 999_999_999

/** O valor pedido não é maior que o maior PI existente. */
export class NumeroPiAbaixoDoMinimo extends Error {}

/** Número que o próximo PI vai receber (pode haver saltos antes dele). */
export async function lerProximoNumeroPi(db: Kysely<Banco>): Promise<number> {
  const { rows } = await sql<{ proximo: string }>`
    select (case when is_called then last_value + 1 else last_value end)::text as proximo from pi_numero_seq
  `.execute(db)
  return Number(rows[0]!.proximo)
}

/** Maior número já gravado em `processos` (0 se não houver). */
export async function lerMaiorNumeroPi(db: Kysely<Banco>): Promise<number> {
  const { rows } = await sql<{ maior: string }>`
    select coalesce(max(substr(numero, 4)::bigint), 0)::text as maior from processos
  `.execute(db)
  return Number(rows[0]!.maior)
}

/**
 * Define o próximo número (`n` > maior PI existente). `setval` não é transacional:
 * chamar como último passo da transação. Devolve o próximo número de antes.
 */
export async function definirProximoNumeroPi(db: Kysely<Banco>, n: number): Promise<number> {
  try {
    const { rows } = await sql<{ anterior: string }>`
      select definir_proximo_numero_pi(${String(n)}::bigint)::text as anterior
    `.execute(db)
    return Number(rows[0]!.anterior)
  } catch (erro) {
    const codigo = (erro as { code?: string } | null)?.code ?? (erro as { cause?: { code?: string } } | null)?.cause?.code
    if (codigo === 'NP001' || codigo === 'NP002') throw new NumeroPiAbaixoDoMinimo()
    throw erro
  }
}
