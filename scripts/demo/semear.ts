// Carga dos dados de demonstração (mock do front) num banco de DESENVOLVIMENTO.
// Nada aqui roda em produção nem no banco de teste: ver `exigirAmbienteDeDesenvolvimento`.
import { randomUUID } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { Banco } from '../../src/banco/conexao.js'
import { definirProximoNumeroPi } from '../../src/banco/numeracao-pi.js'
import { nomeDoBanco } from '../../src/banco/url.js'
import {
  empresaConfigPadrao,
  empresas,
  preferenciasSistemaPadrao,
  processos,
  TRIBUTOS_CATALOGO_PADRAO,
  usuarios,
} from './dados.js'

export class ErroSeed extends Error {}

/**
 * Recusa tudo que não seja claramente o banco local de desenvolvimento:
 * produção, host remoto, banco de teste ou banco cujo nome não termine em
 * `_dev`. O seed escreve em muitas tabelas: errar o alvo seria grave.
 */
export function exigirAmbienteDeDesenvolvimento(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV === 'production') throw new ErroSeed('Recusado: NODE_ENV=production.')
  const host = (env.DB_HOST ?? 'localhost').toLowerCase()
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
    throw new ErroSeed('Recusado: o banco não é local (DB_HOST).')
  }
  const dev = nomeDoBanco({ teste: false, env })
  const teste = nomeDoBanco({ teste: true, env })
  if (dev === teste) throw new ErroSeed('Recusado: DB_NOME e DB_NOME_TESTE são o mesmo banco.')
  if (!/_dev$/.test(dev)) throw new ErroSeed('Recusado: o banco de desenvolvimento precisa terminar em _dev.')
}

/** Meio-dia em Brasília (UTC-3): a volta para data não muda de dia. */
const instante = (data: string, segundos = 0) => new Date(`${data}T15:00:${String(segundos).padStart(2, '0')}Z`)

const chave = (nome: string) => nome.toLocaleLowerCase('pt-BR')

export interface ResumoSeed {
  empresas: number
  processos: number
  usuarios: number
}

/**
 * Grava tudo numa transação: se algo falhar, nada fica. Só entra num banco sem
 * processos nem empresas. Os números dos PIs do mock (PI-1024...) são
 * preservados: a sequence é posicionada antes de cada insert (o gatilho
 * atribui `PI-{nextval}`), em ordem crescente, e termina no maior número + 1.
 * `setval` não é transacional: se a carga falhar depois, a sequence fica à frente
 * (só deixa um salto; o banco de desenvolvimento é descartável).
 */
export async function semearDemo(db: Kysely<Banco>): Promise<ResumoSeed> {
  // Já dentro de uma transação (os testes a desfazem no fim): usa a mesma.
  const dentro = <T>(f: (trx: Kysely<Banco>) => Promise<T>) => (db.isTransaction ? f(db) : db.transaction().execute(f))
  return dentro(async (trx) => {
    const ja = await trx.selectFrom('processos').select('id').limit(1).executeTakeFirst()
    const jaEmpresa = await trx.selectFrom('empresas').select('id').limit(1).executeTakeFirst()
    if (ja || jaEmpresa) {
      throw new ErroSeed('O banco já tem processos ou empresas. Os dados de demonstração só entram num banco vazio.')
    }

    const idEmpresa = new Map<string, string>()
    const agora = Date.now()
    for (const [posicao, e] of empresas.entries()) {
      const novo = randomUUID()
      idEmpresa.set(e.id, novo)
      await trx
        .insertInto('empresas')
        .values({
          id: novo,
          nomeFantasia: e.nomeFantasia,
          razaoSocial: e.razaoSocial,
          estrangeira: e.estrangeira,
          cnpj: e.cnpj || null,
          taxId: e.taxId || null,
          pais: e.pais || null,
          site: e.site || null,
          telefone: e.telefone || null,
          email: e.email || null,
          ativo: e.ativo,
          // A lista mostra da mais nova para a mais antiga: mantém a ordem do mock.
          criadoEm: new Date(agora - posicao * 1000),
        })
        .execute()
      if (e.tiposRelacionamento.length > 0) {
        await trx
          .insertInto('empresaRelacionamentos')
          .values(e.tiposRelacionamento.map((tipo) => ({ empresaId: novo, tipo })))
          .execute()
      }
      if (e.contatos.length > 0) {
        await trx
          .insertInto('contatosEmpresa')
          .values(
            e.contatos.map((c, ordem) => ({
              empresaId: novo,
              nome: c.nome,
              telefone: c.telefone || null,
              email: c.email || null,
              ativo: c.ativo,
              ordem,
            })),
          )
          .execute()
      }
    }

    // Quem já existe (o administrador real, por e-mail) fica como está. Os
    // demais não têm conta de acesso: aparecem na lista, mas não entram.
    const existentes = await trx.selectFrom('usuarios').select('email').execute()
    const emails = new Set(existentes.map((u) => u.email.toLowerCase()))
    let novosUsuarios = 0
    for (const u of usuarios) {
      if (emails.has(u.email.toLowerCase())) continue
      await trx
        .insertInto('usuarios')
        .values({
          nome: u.nome,
          email: u.email,
          cargo: u.cargo ?? null,
          papel: u.papel ?? 'admin',
          ativo: u.ativo,
          criadoEm: instante(u.criadoEm),
        })
        .execute()
      novosUsuarios++
    }

    const catalogo = await trx.selectFrom('tributosCatalogo').select(['id', 'nome']).execute()
    const catalogoPorNome = new Map(catalogo.map((t) => [chave(t.nome), t.id]))
    for (const t of TRIBUTOS_CATALOGO_PADRAO) {
      if (catalogoPorNome.has(chave(t.nome))) continue
      const novo = await trx
        .insertInto('tributosCatalogo')
        .values({ nome: t.nome, ativo: t.ativo, padrao: t.padrao })
        .returning('id')
        .executeTakeFirstOrThrow()
      catalogoPorNome.set(chave(t.nome), novo.id)
    }

    const c = empresaConfigPadrao
    await trx
      .updateTable('empresaConfig')
      .set({
        nome: c.nome,
        razaoSocial: c.razaoSocial,
        cnpj: c.cnpj,
        responsavel: c.responsavel,
        endereco: c.endereco,
        email: c.email,
        telefone: c.telefone,
        banco: c.dadosBancarios.banco,
        agencia: c.dadosBancarios.agencia,
        conta: c.dadosBancarios.conta,
        pix: c.dadosBancarios.pix,
      })
      .execute()
    await trx
      .updateTable('preferenciasSistema')
      .set({ separadorNumeroPi: preferenciasSistemaPadrao.separadorNumeroPi })
      .execute()

    const numeroDe = (numero: string) => Number(/^PI-(\d+)$/.exec(numero)?.[1])
    const emOrdem = [...processos].sort((a, b) => numeroDe(a.numero) - numeroDe(b.numero))
    for (const p of emOrdem) {
      const n = Number(/^PI-(\d+)$/.exec(p.numero)?.[1])
      if (!Number.isInteger(n)) throw new ErroSeed('Número de PI fora do padrão PI-{n} nos dados.')
      // A próxima chamada de `nextval` (no gatilho) devolve `n`.
      await definirProximoNumeroPi(trx, n)
      const clienteId = idEmpresa.get(p.clienteId)
      if (!clienteId) throw new ErroSeed('Cliente do PI ausente nos dados.')
      const { id: processoId } = await trx
        .insertInto('processos')
        .values({
          clienteId,
          status: p.status,
          modal: p.modal,
          exportadorId: p.exportadorId ? (idEmpresa.get(p.exportadorId) ?? null) : null,
          referenciaCliente: p.referenciaCliente ?? null,
          fornecedorFreteId: p.fornecedorFreteId ? (idEmpresa.get(p.fornecedorFreteId) ?? null) : null,
          licencaImportacao: p.licencaImportacao ?? null,
          tipoCarga: p.tipoCarga ?? null,
          navio: p.navio ?? null,
          origem: p.origem ?? null,
          destino: p.destino ?? null,
          previsaoEmbarque: p.previsaoEmbarque ?? null,
          previsaoChegada: p.previsaoChegada ?? null,
          hblHawb: p.hblHawb ?? null,
          conhecimentoEmbarque: p.conhecimentoEmbarque ?? null,
          dataLiberacaoMapa: p.dataLiberacaoMapa ?? null,
          dataChegada: p.dataChegada ?? null,
          dataPresencaCarga: p.dataPresencaCarga ?? null,
          numerarioEnviadoEm: p.numerarioEnviadoEm ?? null,
          numerarioPagoEm: p.numerarioPagoEm ?? null,
          numeroDi: p.numeroDi ?? null,
          dataCi: p.dataCi ?? null,
          dataSiscargo: p.dataSiscargo ?? null,
          dataIcms: p.dataIcms ?? null,
          dataEncerramento: p.dataEncerramento ?? null,
          canalParametrizacao: p.canalParametrizacao ?? null,
          criadoEm: instante(p.criadoEm),
          atualizadoEm: instante(p.atualizadoEm),
        })
        .returning('id')
        .executeTakeFirstOrThrow()

      const cotados = (p.fornecedoresCotadosIds ?? []).map((e, ordem) => ({
        processoId,
        empresaId: idEmpresa.get(e)!,
        ordem,
      }))
      if (cotados.length > 0) await trx.insertInto('processoFornecedoresCotados').values(cotados).execute()

      if (p.produtos.length > 0) {
        await trx
          .insertInto('processoProdutos')
          .values(
            p.produtos.map((item, ordem) => ({
              processoId,
              nome: item.nome,
              quantidade: item.quantidade.toFixed(3),
              unidadeMedida: item.unidadeMedida,
              ordem,
            })),
          )
          .execute()
      }

      if (p.numerario) {
        const numerario = await trx
          .insertInto('numerarios')
          .values({
            processoId,
            invoice: p.numerario.invoice,
            cotacaoMoeda: p.numerario.cotacaoMoeda.toFixed(4),
            status: p.numerario.status,
          })
          .returning('id')
          .executeTakeFirstOrThrow()
        await trx
          .insertInto('numerarioTributos')
          .values(
            p.numerario.tributos.map((item, ordem) => ({
              numerarioId: numerario.id,
              descricao: item.descricao,
              valor: item.valor.toFixed(2),
              tributoCatalogoId: catalogoPorNome.get(chave(item.descricao)) ?? null,
              ordem,
            })),
          )
          .execute()
      }

      for (const [posicao, comentario] of p.comentarios.entries()) {
        const autor = await trx
          .selectFrom('usuarios')
          .select('id')
          .where('nome', '=', comentario.autor)
          .limit(1)
          .executeTakeFirst()
        await trx
          .insertInto('comentarios')
          .values({
            processoId,
            autor: comentario.autor,
            usuarioId: autor?.id ?? null,
            texto: comentario.texto,
            criadoEm: instante(comentario.criadoEm, posicao),
            visivelNoPortal: comentario.visivelNoPortal,
            estagio: comentario.estagio ?? null,
            ativo: comentario.ativo,
          })
          .execute()
      }
    }

    return { empresas: empresas.length, processos: processos.length, usuarios: novosUsuarios }
  })
}
