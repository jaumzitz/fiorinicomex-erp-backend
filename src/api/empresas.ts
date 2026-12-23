// Empresas e contatos: soft delete, sem DELETE. Toda mutação devolve a
// `Empresa` completa (com contatos ativos e inativos).
import type { FastifyInstance } from 'fastify'
import { sql, type Kysely } from 'kysely'
import { z } from 'zod'
import type { Banco } from '../banco/conexao.js'
import { TIPOS_RELACIONAMENTO_EMPRESA, type Empresa, type TipoRelacionamentoEmpresa } from '../dominio.js'
import { atorDe, auditar, diferencas, type Ator } from './auditoria.js'
import { conflito, invalido, naoEncontrado, violouUnico } from './erros.js'
import {
  cnpjValido,
  exigirEmail,
  normalizarCnpj,
  parametroId,
  semCorpo,
  textoLivre,
  textoObrigatorio,
  textoOpcional,
  validar,
} from './validacao.js'

const CNPJ_UNICO = 'empresas_cnpj_normalizado_unico_idx'

export async function carregarEmpresas(db: Kysely<Banco>, empresaId?: string): Promise<Empresa[]> {
  const uma = empresaId !== undefined
  const empresas = await db
    .selectFrom('empresas')
    .selectAll()
    .$if(uma, (q) => q.where('id', '=', empresaId!))
    .orderBy('criadoEm', 'desc')
    .orderBy('id')
    .execute()
  const relacionamentos = await db
    .selectFrom('empresaRelacionamentos')
    .selectAll()
    .$if(uma, (q) => q.where('empresaId', '=', empresaId!))
    .execute()
  const contatos = await db
    .selectFrom('contatosEmpresa')
    .selectAll()
    .$if(uma, (q) => q.where('empresaId', '=', empresaId!))
    .orderBy('ordem')
    .orderBy('id')
    .execute()

  return empresas.map((e) => ({
    id: e.id,
    nomeFantasia: e.nomeFantasia,
    razaoSocial: e.razaoSocial,
    tiposRelacionamento: TIPOS_RELACIONAMENTO_EMPRESA.filter((tipo) =>
      relacionamentos.some((r) => r.empresaId === e.id && r.tipo === tipo),
    ),
    estrangeira: e.estrangeira,
    cnpj: e.cnpj ?? undefined,
    taxId: e.taxId ?? undefined,
    pais: e.pais ?? undefined,
    site: e.site ?? undefined,
    telefone: e.telefone ?? undefined,
    email: e.email ?? undefined,
    contatos: contatos
      .filter((c) => c.empresaId === e.id)
      .map((c) => ({
        id: c.id,
        nome: c.nome,
        telefone: c.telefone ?? undefined,
        email: c.email ?? undefined,
        ativo: c.ativo,
      })),
    ativo: e.ativo,
  }))
}

async function carregarEmpresa(db: Kysely<Banco>, empresaId: string) {
  const [empresa] = await carregarEmpresas(db, empresaId)
  if (!empresa) throw naoEncontrado()
  return empresa
}

async function exigirEmpresa(db: Kysely<Banco>, empresaId: string) {
  const linha = await db.selectFrom('empresas').selectAll().where('id', '=', empresaId).forUpdate().executeTakeFirst()
  if (!linha) throw naoEncontrado()
  return linha
}

/** Dígitos verificadores e unicidade, só quando o CNPJ muda. Empresa inativa também conta. */
async function exigirCnpj(db: Kysely<Banco>, cnpj: string | null | undefined, atualId?: string) {
  if (!cnpj) return
  if (!cnpjValido(cnpj)) throw invalido('cnpj', 'formato_invalido')
  const igual = await db
    .selectFrom('empresas')
    .select('id')
    .where(sql<string>`upper(regexp_replace(cnpj, '[\\s./-]', '', 'g'))`, '=', normalizarCnpj(cnpj))
    .$if(atualId !== undefined, (q) => q.where('id', '<>', atualId!))
    .executeTakeFirst()
  if (igual) throw conflito('cnpj_duplicado', 'Já existe uma empresa com este CNPJ.')
}

async function gravarTipos(db: Kysely<Banco>, empresaId: string, tipos: TipoRelacionamentoEmpresa[]) {
  await db.deleteFrom('empresaRelacionamentos').where('empresaId', '=', empresaId).execute()
  const unicos = [...new Set(tipos)]
  if (unicos.length > 0) {
    await db
      .insertInto('empresaRelacionamentos')
      .values(unicos.map((tipo) => ({ empresaId, tipo })))
      .execute()
  }
}

const tipos = z.array(z.enum(TIPOS_RELACIONAMENTO_EMPRESA)).max(20)

const esquemaContato = z.strictObject({
  nome: textoLivre(200).optional(),
  telefone: textoOpcional(50),
  email: textoOpcional(200),
})

const camposOpcionais = {
  cnpj: textoOpcional(30),
  taxId: textoOpcional(60),
  pais: textoOpcional(100),
  site: textoOpcional(300),
  telefone: textoOpcional(50),
  email: textoOpcional(200),
}

const esquemaCriar = z.strictObject({
  nomeFantasia: textoObrigatorio(200),
  razaoSocial: textoObrigatorio(200),
  tiposRelacionamento: tipos.min(1),
  estrangeira: z.boolean(),
  ...camposOpcionais,
  contatos: z.array(esquemaContato).max(50).optional(),
})

const esquemaPatch = z.strictObject({
  nomeFantasia: textoObrigatorio(200).optional(),
  razaoSocial: textoObrigatorio(200).optional(),
  // Pode ficar vazio: a tela marca e desmarca um papel por vez.
  tiposRelacionamento: tipos.optional(),
  estrangeira: z.boolean().optional(),
  ...camposOpcionais,
})

async function inserirContato(db: Kysely<Banco>, empresaId: string, contato: z.output<typeof esquemaContato>) {
  exigirEmail('email', contato.email)
  const { ordem } = await db
    .selectFrom('contatosEmpresa')
    .select(sql<number>`coalesce(max(ordem), 0) + 1`.as('ordem'))
    .where('empresaId', '=', empresaId)
    .executeTakeFirstOrThrow()
  await db
    .insertInto('contatosEmpresa')
    .values({
      empresaId,
      nome: contato.nome ?? '',
      telefone: contato.telefone ?? null,
      email: contato.email ?? null,
      ordem,
    })
    .execute()
}

type Rota = { Params: { id: string } }
type RotaContato = { Params: { id: string; contatoId: string } }

export function rotasEmpresas(app: FastifyInstance, db: Kysely<Banco>): void {
  const gravar = async (empresaId: string, escrita: (trx: Kysely<Banco>) => Promise<unknown>) => {
    try {
      return await db.transaction().execute(async (trx) => {
        await escrita(trx)
        return carregarEmpresa(trx, empresaId)
      })
    } catch (erro) {
      // Duas requisições com o mesmo CNPJ ao mesmo tempo: o índice decide.
      if (violouUnico(erro, CNPJ_UNICO)) throw conflito('cnpj_duplicado', 'Já existe uma empresa com este CNPJ.')
      throw erro
    }
  }

  const lerConsistente = <T>(leitura: (trx: Kysely<Banco>) => Promise<T>) =>
    db.transaction().setIsolationLevel('repeatable read').execute(leitura)

  app.get('/empresas', () => lerConsistente((trx) => carregarEmpresas(trx)))

  app.get<Rota>('/empresas/:id', (req) => lerConsistente((trx) => carregarEmpresa(trx, parametroId(req.params.id))))

  app.post('/empresas', async (req, reply) => {
    const dados = validar(esquemaCriar, req.body)
    exigirEmail('email', dados.email)
    const ator = atorDe(req)
    const novoId = crypto.randomUUID()
    const empresa = await gravar(novoId, async (trx) => {
      await exigirCnpj(trx, dados.cnpj)
      await trx
        .insertInto('empresas')
        .values({
          id: novoId,
          nomeFantasia: dados.nomeFantasia,
          razaoSocial: dados.razaoSocial,
          estrangeira: dados.estrangeira,
          cnpj: dados.cnpj ?? null,
          taxId: dados.taxId ?? null,
          pais: dados.pais ?? null,
          site: dados.site ?? null,
          telefone: dados.telefone ?? null,
          email: dados.email ?? null,
        })
        .execute()
      await gravarTipos(trx, novoId, dados.tiposRelacionamento)
      for (const contato of dados.contatos ?? []) await inserirContato(trx, novoId, contato)
      await auditar(trx, ator, {
        acao: 'empresa.criada',
        entidade: 'empresas',
        entidadeId: novoId,
        depois: { cnpj: dados.cnpj ?? null, tiposRelacionamento: dados.tiposRelacionamento },
      })
    })
    return reply.code(201).send(empresa)
  })

  app.patch<Rota>('/empresas/:id', (req) => {
    const empresaId = parametroId(req.params.id)
    const dados = validar(esquemaPatch, req.body)
    const ator = atorDe(req)
    return gravar(empresaId, async (trx) => {
      const atual = await exigirEmpresa(trx, empresaId)
      if (dados.cnpj !== undefined && dados.cnpj !== atual.cnpj) await exigirCnpj(trx, dados.cnpj, empresaId)
      exigirEmail('email', dados.email, atual.email)

      const mudou = diferencas(atual, {
        nomeFantasia: dados.nomeFantasia,
        razaoSocial: dados.razaoSocial,
        estrangeira: dados.estrangeira,
        cnpj: dados.cnpj,
        taxId: dados.taxId,
        pais: dados.pais,
        site: dados.site,
        telefone: dados.telefone,
        email: dados.email,
      })
      if (mudou) {
        await trx.updateTable('empresas').set(mudou.depois).where('id', '=', empresaId).execute()
      }

      let tiposAlterados: { antes: string[]; depois: string[] } | undefined
      if (dados.tiposRelacionamento) {
        const antes = (await carregarEmpresa(trx, empresaId)).tiposRelacionamento
        const depois = TIPOS_RELACIONAMENTO_EMPRESA.filter((t) => dados.tiposRelacionamento!.includes(t))
        if (antes.join() !== depois.join()) {
          await gravarTipos(trx, empresaId, depois)
          // Os papéis são de outra tabela: o gatilho de `atualizado_em` só roda em UPDATE.
          await trx.updateTable('empresas').set({ atualizadoEm: new Date() }).where('id', '=', empresaId).execute()
          tiposAlterados = { antes, depois }
        }
      }

      const cnpjMudou = mudou !== null && 'cnpj' in mudou.depois
      if (cnpjMudou || tiposAlterados) {
        await auditar(trx, ator, {
          acao: 'empresa.atualizada',
          entidade: 'empresas',
          entidadeId: empresaId,
          antes: {
            ...(cnpjMudou ? { cnpj: atual.cnpj } : {}),
            ...(tiposAlterados ? { tiposRelacionamento: tiposAlterados.antes } : {}),
          },
          depois: {
            ...(cnpjMudou ? { cnpj: dados.cnpj ?? null } : {}),
            ...(tiposAlterados ? { tiposRelacionamento: tiposAlterados.depois } : {}),
          },
        })
      }
    })
  })

  for (const [caminho, ativo, acao] of [
    ['inativar', false, 'empresa.inativada'],
    ['reativar', true, 'empresa.reativada'],
  ] as const) {
    app.post<Rota>(`/empresas/:id/${caminho}`, (req) => {
      semCorpo(req.body)
      const empresaId = parametroId(req.params.id)
      const ator: Ator = atorDe(req)
      return gravar(empresaId, async (trx) => {
        const atual = await exigirEmpresa(trx, empresaId)
        if (atual.ativo === ativo) return
        await trx.updateTable('empresas').set({ ativo }).where('id', '=', atual.id).execute()
        await auditar(trx, ator, { acao, entidade: 'empresas', entidadeId: atual.id })
      })
    })
  }

  // Contatos

  const exigirContato = async (trx: Kysely<Banco>, empresaId: string, contatoId: string) => {
    const linha = await trx
      .selectFrom('contatosEmpresa')
      .selectAll()
      .where('id', '=', contatoId)
      .where('empresaId', '=', empresaId)
      .forUpdate()
      .executeTakeFirst()
    if (!linha) throw naoEncontrado()
    return linha
  }

  app.post<Rota>('/empresas/:id/contatos', async (req, reply) => {
    const empresaId = parametroId(req.params.id)
    const dados = validar(esquemaContato, req.body)
    const empresa = await gravar(empresaId, async (trx) => {
      await exigirEmpresa(trx, empresaId)
      await inserirContato(trx, empresaId, dados)
    })
    return reply.code(201).send(empresa)
  })

  app.patch<RotaContato>('/empresas/:id/contatos/:contatoId', (req) => {
    const empresaId = parametroId(req.params.id)
    const contatoId = parametroId(req.params.contatoId)
    const dados = validar(esquemaContato, req.body)
    return gravar(empresaId, async (trx) => {
      const atual = await exigirContato(trx, empresaId, contatoId)
      exigirEmail('email', dados.email, atual.email)
      const mudou = diferencas(
        { nome: atual.nome, telefone: atual.telefone, email: atual.email },
        { nome: dados.nome, telefone: dados.telefone, email: dados.email },
      )
      if (!mudou) return
      await trx.updateTable('contatosEmpresa').set(mudou.depois).where('id', '=', contatoId).execute()
    })
  })

  for (const [caminho, ativo] of [
    ['inativar', false],
    ['reativar', true],
  ] as const) {
    app.post<RotaContato>(`/empresas/:id/contatos/:contatoId/${caminho}`, (req) => {
      semCorpo(req.body)
      const empresaId = parametroId(req.params.id)
      const contatoId = parametroId(req.params.contatoId)
      return gravar(empresaId, async (trx) => {
        await exigirContato(trx, empresaId, contatoId)
        await trx.updateTable('contatosEmpresa').set({ ativo }).where('id', '=', contatoId).execute()
      })
    })
  }
}
