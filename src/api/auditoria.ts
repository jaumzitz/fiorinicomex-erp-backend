// Auditoria das escritas sensíveis de /api/interno (docs/06, seção 7).
// Chamar dentro da mesma transação da escrita: se a auditoria falhar, a
// escrita volta junto.
import type { FastifyRequest } from 'fastify'
import type { Kysely } from 'kysely'
import { registrarAuditoria } from '../auth/auditoria.js'
import type { Banco, PapelUsuario } from '../banco/conexao.js'
import { ErroApi } from './erros.js'

/** Quem age: sempre a sessão, nunca o corpo da requisição. */
export interface Ator {
  id: string
  nome: string
  papel: PapelUsuario
  ip: string
}

export function atorDe(req: FastifyRequest): Ator {
  const u = req.usuario
  if (!u) throw new ErroApi(401, 'nao_autenticado', 'Sessão ausente ou expirada.')
  return { id: u.id, nome: u.nome, papel: u.papel, ip: req.ip }
}

export interface Registro {
  acao: string
  /** Nome da tabela principal, p. ex. `processos`. */
  entidade: string
  entidadeId?: string
  /** PI a que o evento pertence (docs/07, seção 2.10). */
  processoId?: string
  antes?: Record<string, unknown>
  depois?: Record<string, unknown>
}

export function auditar(db: Kysely<Banco>, ator: Ator, r: Registro): Promise<void> {
  return registrarAuditoria(db, {
    usuarioId: ator.id,
    grupo: ator.papel,
    acao: r.acao,
    entidade: r.entidade,
    entidadeId: r.entidadeId ?? null,
    processoId: r.processoId ?? null,
    valorAnterior: r.antes ?? null,
    valorNovo: r.depois ?? null,
    ip: ator.ip,
  })
}

/** Só as colunas de `novo` que diferem de `atual` (e não são `undefined`); `null` se nada muda. */
export function diferencas<T extends object>(atual: T, novo: { [K in keyof T]?: T[K] | undefined }) {
  const chaves = (Object.keys(novo) as (keyof T)[]).filter((c) => novo[c] !== undefined && novo[c] !== atual[c])
  if (chaves.length === 0) return null
  const recorte = (origem: { [K in keyof T]?: T[K] | undefined }) =>
    Object.fromEntries(chaves.map((c) => [c, origem[c]])) as Partial<T>
  return { antes: recorte(atual), depois: recorte(novo) }
}
