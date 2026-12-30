// Usuários internos (docs/07, seção 2.5). Convite por e-mail: a conta nasce
// sem senha conhecida e o convidado a define pelo link. Auto-cadastro segue
// desligado. Nunca devolve `auth_id` nem dado de autenticação.
import type { FastifyInstance } from 'fastify'
import { sql, type Kysely, type Selectable } from 'kysely'
import { z } from 'zod'
import type { Auth } from '../auth/auth.js'
import { criarContaConvidada, encerrarSessoes, enviarConvite, removerContaAuth } from '../auth/convite.js'
import type { EnviarEmail } from '../auth/email.js'
import type { Banco } from '../banco/conexao.js'
import { PAPEIS_USUARIO, type Usuario } from '../dominio.js'
import { atorDe, auditar, diferencas, type Ator } from './auditoria.js'
import { conflito, naoEncontrado, proibido, violouUnico } from './erros.js'
import { exigirEmail, parametroId, semCorpo, textoObrigatorio, textoOpcional, validar } from './validacao.js'

type Rota = { Params: { id: string } }

export interface ServicoUsuarios {
  auth: Auth
  enviarEmail: EnviarEmail
  urlPublica: string
}

const paraUsuario = (u: Selectable<Banco['usuarios']>): Usuario => ({
  id: u.id,
  nome: u.nome,
  email: u.email,
  ...(u.cargo ? { cargo: u.cargo } : {}),
  criadoEm: u.criadoEm.toISOString(),
  ativo: u.ativo,
  papel: u.papel,
})

async function exigirUsuario(db: Kysely<Banco>, usuarioId: string) {
  const linha = await db.selectFrom('usuarios').selectAll().where('id', '=', usuarioId).forUpdate().executeTakeFirst()
  if (!linha) throw naoEncontrado()
  return linha
}

const emailLivre = async (db: Kysely<Banco>, email: string) =>
  !(await db
    .selectFrom('usuarios')
    .select('id')
    .where(sql<string>`lower(email)`, '=', email.toLowerCase())
    .executeTakeFirst())

const papel = z.enum(PAPEIS_USUARIO)

/** Só `admin` cria, edita outra pessoa, muda papel, inativa ou reativa: senão o papel deixaria de ser um limite (docs/07, seção 2.5). */
function exigirAdmin(ator: Ator) {
  if (ator.papel !== 'admin') throw proibido()
}

/** O sistema nunca fica sem administrador ativo (break-glass: docs/06, seção 2.7). */
async function exigirOutroAdminAtivo(db: Kysely<Banco>, usuarioId: string) {
  const outros = await db
    .selectFrom('usuarios')
    .select('id')
    .where('papel', '=', 'admin')
    .where('ativo', '=', true)
    .where('id', '<>', usuarioId)
    .forUpdate()
    .execute()
  if (outros.length === 0) {
    throw conflito('ultimo_admin', 'O sistema precisa de pelo menos um administrador ativo.')
  }
}

export function rotasUsuarios(app: FastifyInstance, db: Kysely<Banco>, servico: ServicoUsuarios): void {
  app.get('/usuarios', async () => {
    const linhas = await db.selectFrom('usuarios').selectAll().orderBy('criadoEm', 'desc').orderBy('id').execute()
    return linhas.map(paraUsuario)
  })

  app.post('/usuarios', async (req, reply) => {
    const ator = atorDe(req)
    exigirAdmin(ator)
    const dados = validar(
      z.strictObject({
        nome: textoObrigatorio(200),
        email: z.string().trim().toLowerCase().min(1).max(200),
        cargo: textoOpcional(100),
        papel: papel.default('admin'),
      }),
      req.body,
    )
    exigirEmail('email', dados.email)
    if (!(await emailLivre(db, dados.email))) throw conflito('email_duplicado', 'Já existe um usuário com este e-mail.')

    const { authId } = await criarContaConvidada(servico.auth, { nome: dados.nome, email: dados.email })
    let usuario: Usuario
    try {
      usuario = await db.transaction().execute(async (trx) => {
        const linha = await trx
          .insertInto('usuarios')
          .values({ nome: dados.nome, email: dados.email, cargo: dados.cargo ?? null, papel: dados.papel, authId })
          .returningAll()
          .executeTakeFirstOrThrow()
        await auditar(trx, ator, {
          acao: 'usuario.criado',
          entidade: 'usuarios',
          entidadeId: linha.id,
          depois: { papel: dados.papel, nome: dados.nome, ...(dados.cargo ? { cargo: dados.cargo } : {}) },
        })
        return paraUsuario(linha)
      })
    } catch (erro) {
      // Desfaz a conta de acesso (apaga também conta e sessões em cascata).
      await removerContaAuth(servico.auth, authId)
      if (violouUnico(erro)) throw conflito('email_duplicado', 'Já existe um usuário com este e-mail.')
      throw erro
    }
    const enviado = await enviarConvite(servico.auth, servico.enviarEmail, servico.urlPublica, { authId, email: dados.email })
    if (!enviado) req.log.error('falha ao enviar o e-mail de convite')
    return reply.code(201).send(usuario)
  })

  // `email` é o login e não muda aqui (campo no corpo: 422).
  app.patch<Rota>('/usuarios/:id', (req) => {
    const usuarioId = parametroId(req.params.id)
    const ator = atorDe(req)
    const dados = validar(
      z.strictObject({ nome: textoObrigatorio(200).optional(), cargo: textoOpcional(100), papel: papel.optional() }),
      req.body,
    )
    // Mudar papel, ou editar outra pessoa, é do admin. Quem não é admin só ajusta o próprio nome e cargo.
    if (dados.papel !== undefined || usuarioId !== ator.id) exigirAdmin(ator)
    return db.transaction().execute(async (trx) => {
      const atual = await exigirUsuario(trx, usuarioId)
      if (dados.papel && dados.papel !== atual.papel && atual.papel === 'admin' && atual.ativo) {
        await exigirOutroAdminAtivo(trx, atual.id)
      }
      const mudou = diferencas(
        { nome: atual.nome, cargo: atual.cargo, papel: atual.papel },
        { nome: dados.nome, cargo: dados.cargo, papel: dados.papel },
      )
      if (mudou) {
        await trx.updateTable('usuarios').set(mudou.depois).where('id', '=', atual.id).execute()
        await auditar(trx, ator, { acao: 'usuario.atualizado', entidade: 'usuarios', entidadeId: atual.id, ...mudou })
      }
      return paraUsuario(await exigirUsuario(trx, atual.id))
    })
  })

  for (const [caminho, ativo, acao] of [
    ['inativar', false, 'usuario.inativado'],
    ['reativar', true, 'usuario.reativado'],
  ] as const) {
    app.post<Rota>(`/usuarios/:id/${caminho}`, async (req) => {
      semCorpo(req.body)
      const usuarioId = parametroId(req.params.id)
      const ator = atorDe(req)
      // Inativar e reativar mexem em quem acessa o sistema: só admin.
      exigirAdmin(ator)
      const { usuario, authId } = await db.transaction().execute(async (trx) => {
        const atual = await exigirUsuario(trx, usuarioId)
        if (atual.ativo !== ativo) {
          if (!ativo) {
            if (atual.id === ator.id) throw conflito('auto_inativacao', 'Você não pode inativar a si mesmo.')
            if (atual.papel === 'admin') await exigirOutroAdminAtivo(trx, atual.id)
          }
          await trx.updateTable('usuarios').set({ ativo }).where('id', '=', atual.id).execute()
          await auditar(trx, ator, { acao, entidade: 'usuarios', entidadeId: atual.id })
        }
        return { usuario: paraUsuario(await exigirUsuario(trx, atual.id)), authId: atual.authId }
      })
      // Inativar apaga as sessões na hora (a API também confere `ativo` a cada pedido).
      if (!ativo && authId) await encerrarSessoes(servico.auth, authId)
      return usuario
    })
  }
}
