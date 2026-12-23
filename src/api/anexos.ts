// Anexos do PI (docs/07, seção 2.2): upload em streaming, download, renomear,
// mudar visibilidade e excluir (linha e arquivo).
//
// Consistência entre banco e disco:
//  - upload: o arquivo vira definitivo (rename) DENTRO da transação, depois do
//    INSERT. Se qualquer passo falhar, a transação desfaz e o arquivo é apagado;
//    não sobra linha sem arquivo. Só uma queda do processo entre o rename e o
//    commit deixa um arquivo órfão (sem linha), nunca o contrário.
//  - exclusão: apaga a linha, confirma e só então apaga o arquivo.
import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { Kysely } from 'kysely'
import { z } from 'zod'
import type { Armazenamento } from '../armazenamento/disco.js'
import { sanitizarNome } from '../armazenamento/nomes.js'
import { TIPOS_ANEXO, ajustarExtensao, tipoPorMime } from '../armazenamento/tipos.js'
import type { Banco } from '../banco/conexao.js'
import { enviarArquivo, LIMITE_ANEXO_BYTES, receberUpload } from './arquivos.js'
import { atorDe, auditar, diferencas } from './auditoria.js'
import { naoEncontrado } from './erros.js'
import { carregarProcesso, exigirProcesso, tocarProcesso } from './processos.js'
import { parametroId, semCorpo, textoObrigatorio, validar } from './validacao.js'

const esquemaPatch = z.strictObject({
  nomeArquivo: textoObrigatorio(200).optional(),
  visivelNoPortal: z.boolean().optional(),
})

type Rota = { Params: { id: string; anexoId: string } }

export function rotasAnexos(app: FastifyInstance, db: Kysely<Banco>, armazenamento: Armazenamento): void {
  const exigirAnexo = async (trx: Kysely<Banco>, processoId: string, anexoId: string) => {
    const linha = await trx
      .selectFrom('anexos')
      .selectAll()
      .where('id', '=', anexoId)
      .where('processoId', '=', processoId)
      .executeTakeFirst()
    if (!linha) throw naoEncontrado()
    return linha
  }

  app.post<{ Params: { id: string } }>(
    '/processos/:id/anexos',
    { bodyLimit: LIMITE_ANEXO_BYTES + 1024 * 1024 },
    async (req, reply) => {
      const processoId = parametroId(req.params.id)
      const ator = atorDe(req)
      // Antes de gravar um byte: o PI existe?
      const existe = await db.selectFrom('processos').select('id').where('id', '=', processoId).executeTakeFirst()
      if (!existe) throw naoEncontrado()

      const recebido = await receberUpload(req, armazenamento, { maximo: LIMITE_ANEXO_BYTES, permitidos: TIPOS_ANEXO })
      // O caminho em disco só tem UUIDs gerados aqui: nada que veio do cliente.
      const anexoId = randomUUID()
      const caminho = `${processoId}/${anexoId}`
      try {
        const processo = await db.transaction().execute(async (trx) => {
          await exigirProcesso(trx, processoId)
          await trx
            .insertInto('anexos')
            .values({
              id: anexoId,
              processoId,
              nomeArquivo: ajustarExtensao(recebido.nomeOriginal, recebido.tipo),
              nomeOriginal: recebido.nomeOriginal,
              tipoMime: recebido.tipo.mime,
              tamanhoBytes: recebido.tamanho,
              visivelNoPortal: false,
              storagePath: caminho,
            })
            .execute()
          await tocarProcesso(trx, processoId)
          await auditar(trx, ator, {
            acao: 'anexo.enviado',
            entidade: 'anexos',
            entidadeId: anexoId,
            depois: { processoId, tipoMime: recebido.tipo.mime, tamanhoBytes: recebido.tamanho },
          })
          await armazenamento.promover(recebido.temporario, caminho)
          return carregarProcesso(trx, processoId)
        })
        return await reply.code(201).send(processo)
      } catch (erro) {
        // Falhou antes do commit (ou no commit): nenhum arquivo fica para trás.
        await armazenamento.descartar(recebido.temporario).catch(() => undefined)
        await armazenamento.remover(caminho).catch(() => undefined)
        throw erro
      }
    },
  )

  app.get<Rota>('/processos/:id/anexos/:anexoId/download', async (req, reply) => {
    const processoId = parametroId(req.params.id)
    const anexoId = parametroId(req.params.anexoId)
    const anexo = await exigirAnexo(db, processoId, anexoId)
    if (!anexo.storagePath) throw naoEncontrado()
    return enviarArquivo(reply, armazenamento, {
      caminho: anexo.storagePath,
      mime: anexo.tipoMime,
      nome: anexo.nomeArquivo,
    })
  })

  app.patch<Rota>('/processos/:id/anexos/:anexoId', (req) => {
    const processoId = parametroId(req.params.id)
    const anexoId = parametroId(req.params.anexoId)
    const dados = validar(esquemaPatch, req.body)
    const ator = atorDe(req)
    return db.transaction().execute(async (trx) => {
      await exigirProcesso(trx, processoId)
      const atual = await exigirAnexo(trx, processoId, anexoId)
      // Mesmo tratamento do upload: sem caminho, sem caractere perigoso, extensão coerente com o tipo.
      let nome = dados.nomeArquivo === undefined ? undefined : sanitizarNome(dados.nomeArquivo)
      const tipo = tipoPorMime(atual.tipoMime)
      if (nome !== undefined && tipo) nome = ajustarExtensao(nome, tipo)
      const mudou = diferencas(
        { nomeArquivo: atual.nomeArquivo, visivelNoPortal: atual.visivelNoPortal },
        { nomeArquivo: nome, visivelNoPortal: dados.visivelNoPortal },
      )
      if (mudou) {
        await trx.updateTable('anexos').set(mudou.depois).where('id', '=', anexoId).execute()
        await tocarProcesso(trx, processoId)
        if (mudou.depois.visivelNoPortal !== undefined) {
          await auditar(trx, ator, {
            acao: 'anexo.visibilidade_alterada',
            entidade: 'anexos',
            entidadeId: anexoId,
            antes: { processoId, visivelNoPortal: atual.visivelNoPortal },
            depois: { processoId, visivelNoPortal: mudou.depois.visivelNoPortal },
          })
        }
      }
      return carregarProcesso(trx, processoId)
    })
  })

  app.delete<Rota>('/processos/:id/anexos/:anexoId', async (req) => {
    semCorpo(req.body)
    const processoId = parametroId(req.params.id)
    const anexoId = parametroId(req.params.anexoId)
    const ator = atorDe(req)
    const apagar: { caminho: string | null } = { caminho: null }
    const processo = await db.transaction().execute(async (trx) => {
      await exigirProcesso(trx, processoId)
      const atual = await exigirAnexo(trx, processoId, anexoId)
      apagar.caminho = atual.storagePath
      await trx.deleteFrom('anexos').where('id', '=', anexoId).execute()
      await tocarProcesso(trx, processoId)
      await auditar(trx, ator, {
        acao: 'anexo.excluido',
        entidade: 'anexos',
        entidadeId: anexoId,
        antes: { processoId, tipoMime: atual.tipoMime, tamanhoBytes: Number(atual.tamanhoBytes) },
      })
      return carregarProcesso(trx, processoId)
    })
    // Depois do commit: se falhar aqui sobra um arquivo sem linha, nunca uma linha sem arquivo.
    if (apagar.caminho) {
      await armazenamento.remover(apagar.caminho).catch(() => req.log.error('falha ao apagar arquivo de anexo excluído'))
    }
    return processo
  })
}
