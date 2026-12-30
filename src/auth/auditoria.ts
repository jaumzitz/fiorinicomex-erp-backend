import { isIP } from 'node:net'
import type { Kysely } from 'kysely'
import type { Banco, PapelUsuario } from '../banco/conexao.js'

/** IPv4 /24 e IPv6 /48 (docs/04: nunca o IP completo). */
export function truncarIp(ip: string | undefined | null): string | null {
  if (!ip) return null
  const limpo = ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip
  const tipo = isIP(limpo)
  if (tipo === 4) return `${limpo.split('.').slice(0, 3).join('.')}.0`
  if (tipo === 6) {
    const [esq = '', dir = ''] = limpo.split('::')
    const grupos = esq ? esq.split(':') : []
    if (!limpo.includes('::')) return `${grupos.slice(0, 3).join(':')}::`
    const total = grupos.length + (dir ? dir.split(':').length : 0)
    const completo = [...grupos, ...Array<string>(Math.max(0, 8 - total)).fill('0'), ...(dir ? dir.split(':') : [])]
    return `${completo.slice(0, 3).join(':')}::`
  }
  return null
}

export interface EventoAuditoria {
  usuarioId?: string | null
  grupo?: PapelUsuario | null
  acao: string
  entidade: string
  entidadeId?: string | null
  /** PI a que o evento pertence (próprio PI ou entidade filha); aparece na tela de logs do PI. */
  processoId?: string | null
  /** Nunca segredo, token, código, senha ou e-mail. */
  valorAnterior?: Record<string, unknown> | null
  valorNovo?: Record<string, unknown> | null
  ip?: string | null
}

export async function registrarAuditoria(db: Kysely<Banco>, e: EventoAuditoria): Promise<void> {
  await db
    .insertInto('auditoria')
    .values({
      usuarioId: e.usuarioId ?? null,
      grupo: e.grupo ?? null,
      acao: e.acao,
      entidade: e.entidade,
      entidadeId: e.entidadeId ?? null,
      processoId: e.processoId ?? null,
      valorAnterior: e.valorAnterior ? JSON.stringify(e.valorAnterior) : null,
      valorNovo: e.valorNovo ? JSON.stringify(e.valorNovo) : null,
      ipTruncado: truncarIp(e.ip),
    })
    .execute()
}
