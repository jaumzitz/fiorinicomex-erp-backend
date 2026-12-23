// Linhas únicas: preferências, dados da empresa e configuração de segurança.
import type { FastifyInstance } from 'fastify'
import { sql, type Kysely } from 'kysely'
import { z } from 'zod'
import type { Banco } from '../banco/conexao.js'
import {
  LIMITES_CONFIGURACAO_SEGURANCA,
  SEPARADORES_NUMERO_PI,
  type ConfiguracaoSeguranca,
  type EmpresaConfig,
  type PreferenciasSistema,
} from '../dominio.js'
import { atorDe, auditar, diferencas } from './auditoria.js'
import { invalido } from './erros.js'
import { cnpjValido, exigirEmail, semCorpo, textoLivre, validar } from './validacao.js'

async function carregarPreferencias(db: Kysely<Banco>): Promise<PreferenciasSistema> {
  const preferencias = await db.selectFrom('preferenciasSistema').selectAll().executeTakeFirstOrThrow()
  const contador = await db.selectFrom('piContador').selectAll().executeTakeFirstOrThrow()
  return {
    separadorNumeroPi: preferencias.separadorNumeroPi,
    proximoNumeroPi: contador.ultimoNumero + 1,
  }
}

const esquemaPreferencias = z.strictObject({
  separadorNumeroPi: z.enum(SEPARADORES_NUMERO_PI).optional(),
  proximoNumeroPi: z.number().int().min(1).max(999_999_999).optional(),
})

const vazio = (v: string | null) => v ?? ''

const urlImagem = (tipo: 'logo' | 'icone', caminho: string) =>
  `/api/interno/empresa-config/imagens/${tipo}?v=${caminho.slice(-36)}`

export async function carregarEmpresaConfig(db: Kysely<Banco>): Promise<EmpresaConfig> {
  const e = await db.selectFrom('empresaConfig').selectAll().executeTakeFirstOrThrow()
  return {
    nome: e.nome,
    razaoSocial: e.razaoSocial,
    cnpj: vazio(e.cnpj),
    responsavel: vazio(e.responsavel),
    endereco: vazio(e.endereco),
    email: vazio(e.email),
    telefone: vazio(e.telefone),
    dadosBancarios: { banco: vazio(e.banco), agencia: vazio(e.agencia), conta: vazio(e.conta), pix: vazio(e.pix) },
    // A URL é uma rota da API (só com sessão); `v` muda a cada upload e invalida o cache.
    ...(e.logoHorizontalCaminho ? { logoHorizontalUrl: urlImagem('logo', e.logoHorizontalCaminho) } : {}),
    ...(e.iconeCaminho ? { iconeUrl: urlImagem('icone', e.iconeCaminho) } : {}),
  }
}

const esquemaEmpresaConfig = z.strictObject({
  nome: textoLivre(200).optional(),
  razaoSocial: textoLivre(200).optional(),
  cnpj: textoLivre(30).optional(),
  responsavel: textoLivre(200).optional(),
  endereco: textoLivre(300).optional(),
  email: textoLivre(200).optional(),
  telefone: textoLivre(50).optional(),
  dadosBancarios: z
    .strictObject({
      banco: textoLivre(100).optional(),
      agencia: textoLivre(30).optional(),
      conta: textoLivre(40).optional(),
      pix: textoLivre(200).optional(),
    })
    .optional(),
})

async function carregarSeguranca(db: Kysely<Banco>): Promise<ConfiguracaoSeguranca> {
  const c = await db.selectFrom('configuracaoSeguranca').selectAll().executeTakeFirstOrThrow()
  return {
    otpValidadeMin: c.otpValidadeMin,
    sessaoLinkDuracaoMin: c.sessaoLinkDuracaoMin,
    otpTentativas: c.otpTentativas,
    otpIntervaloEnvioSeg: c.otpIntervaloEnvioSeg,
    otpEnviosPorHora: c.otpEnviosPorHora,
    linkValidadeDiasPosEncerramento: c.linkValidadeDiasPosEncerramento,
    // Só depois da primeira alteração por um usuário (antes, é a linha padrão).
    ...(c.atualizadoPor ? { atualizadoEm: c.atualizadoEm.toISOString(), atualizadoPor: c.atualizadoPor } : {}),
  }
}

const faixa = (campo: keyof typeof LIMITES_CONFIGURACAO_SEGURANCA) => {
  const { min, max } = LIMITES_CONFIGURACAO_SEGURANCA[campo]
  return z.number().int().min(min).max(max).optional()
}

const esquemaSeguranca = z.strictObject({
  otpValidadeMin: faixa('otpValidadeMin'),
  sessaoLinkDuracaoMin: faixa('sessaoLinkDuracaoMin'),
  otpTentativas: faixa('otpTentativas'),
  otpIntervaloEnvioSeg: faixa('otpIntervaloEnvioSeg'),
  otpEnviosPorHora: faixa('otpEnviosPorHora'),
  linkValidadeDiasPosEncerramento: faixa('linkValidadeDiasPosEncerramento'),
})

export function rotasConfiguracoes(app: FastifyInstance, db: Kysely<Banco>): void {
  const lerConsistente = <T>(leitura: (trx: Kysely<Banco>) => Promise<T>) =>
    db.transaction().setIsolationLevel('repeatable read').execute(leitura)

  app.get('/preferencias', () => lerConsistente(carregarPreferencias))

  // docs/07 diz PUT e docs/09 (e o front) PATCH: as duas fazem o mesmo, parcial.
  const atualizarPreferencias = (req: Parameters<typeof atorDe>[0]) => {
    const dados = validar(esquemaPreferencias, req.body)
    const ator = atorDe(req)
    return db.transaction().execute(async (trx) => {
      // Trava o contador: criar PI e mudar o próximo número não se cruzam.
      await trx.selectFrom('piContador').select('ultimoNumero').forUpdate().executeTakeFirstOrThrow()
      const antes = await carregarPreferencias(trx)
      const { separadorNumeroPi, proximoNumeroPi } = dados
      if (proximoNumeroPi !== undefined && proximoNumeroPi !== antes.proximoNumeroPi) {
        const { maior } = await trx
          .selectFrom('processos')
          .select(sql<string>`coalesce(max(substr(numero, 4)::bigint), 0)`.as('maior'))
          .executeTakeFirstOrThrow()
        if (proximoNumeroPi <= Number(maior)) throw invalido('proximoNumeroPi', 'abaixo_do_minimo')
        await trx.updateTable('piContador').set({ ultimoNumero: proximoNumeroPi - 1 }).execute()
      }
      if (separadorNumeroPi) {
        await trx.updateTable('preferenciasSistema').set({ separadorNumeroPi }).execute()
      }
      const depois = await carregarPreferencias(trx)
      const mudou = diferencas(antes, depois)
      if (mudou) {
        await auditar(trx, ator, { acao: 'preferencias.atualizada', entidade: 'preferencias_sistema', ...mudou })
      }
      return depois
    })
  }
  app.patch('/preferencias', atualizarPreferencias)
  app.put('/preferencias', atualizarPreferencias)

  app.get('/empresa-config', () => lerConsistente(carregarEmpresaConfig))

  app.patch('/empresa-config', (req) => {
    const dados = validar(esquemaEmpresaConfig, req.body)
    const ator = atorDe(req)
    return db.transaction().execute(async (trx) => {
      const atual = await trx.selectFrom('empresaConfig').selectAll().forUpdate().executeTakeFirstOrThrow()
      if (dados.cnpj && dados.cnpj !== atual.cnpj && !cnpjValido(dados.cnpj)) {
        throw invalido('cnpj', 'formato_invalido')
      }
      exigirEmail('email', dados.email, atual.email)
      const mudou = diferencas(
        {
          nome: atual.nome,
          razaoSocial: atual.razaoSocial,
          cnpj: vazio(atual.cnpj),
          responsavel: vazio(atual.responsavel),
          endereco: vazio(atual.endereco),
          email: vazio(atual.email),
          telefone: vazio(atual.telefone),
          banco: vazio(atual.banco),
          agencia: vazio(atual.agencia),
          conta: vazio(atual.conta),
          pix: vazio(atual.pix),
        },
        {
          nome: dados.nome,
          razaoSocial: dados.razaoSocial,
          cnpj: dados.cnpj,
          responsavel: dados.responsavel,
          endereco: dados.endereco,
          email: dados.email,
          telefone: dados.telefone,
          banco: dados.dadosBancarios?.banco,
          agencia: dados.dadosBancarios?.agencia,
          conta: dados.dadosBancarios?.conta,
          pix: dados.dadosBancarios?.pix,
        },
      )
      if (mudou) {
        await trx.updateTable('empresaConfig').set(mudou.depois).where('id', '=', atual.id).execute()
        // Dados bancários vão no numerário do cliente: guarda o antes e o depois.
        await auditar(trx, ator, { acao: 'empresa_config.atualizada', entidade: 'empresa_config', entidadeId: atual.id, ...mudou })
      }
      return carregarEmpresaConfig(trx)
    })
  })

  app.get('/configuracao-seguranca', () => lerConsistente(carregarSeguranca))

  async function atualizarSeguranca(
    ator: ReturnType<typeof atorDe>,
    dados: z.output<typeof esquemaSeguranca>,
  ): Promise<ConfiguracaoSeguranca> {
    return db.transaction().execute(async (trx) => {
      const atual = await trx.selectFrom('configuracaoSeguranca').selectAll().forUpdate().executeTakeFirstOrThrow()
      const mudou = diferencas(
        {
          otpValidadeMin: atual.otpValidadeMin,
          sessaoLinkDuracaoMin: atual.sessaoLinkDuracaoMin,
          otpTentativas: atual.otpTentativas,
          otpIntervaloEnvioSeg: atual.otpIntervaloEnvioSeg,
          otpEnviosPorHora: atual.otpEnviosPorHora,
          linkValidadeDiasPosEncerramento: atual.linkValidadeDiasPosEncerramento,
        },
        dados,
      )
      if (mudou) {
        await trx
          .updateTable('configuracaoSeguranca')
          .set({ ...mudou.depois, atualizadoPor: ator.id })
          .where('id', '=', atual.id)
          .execute()
        await auditar(trx, ator, {
          acao: 'configuracao_seguranca.atualizada',
          entidade: 'configuracao_seguranca',
          entidadeId: atual.id,
          ...mudou,
        })
      }
      return carregarSeguranca(trx)
    })
  }

  app.patch('/configuracao-seguranca', (req) => atualizarSeguranca(atorDe(req), validar(esquemaSeguranca, req.body)))

  app.post('/configuracao-seguranca/restaurar-padrao', (req) => {
    semCorpo(req.body)
    const padrao = Object.fromEntries(
      Object.entries(LIMITES_CONFIGURACAO_SEGURANCA).map(([campo, l]) => [campo, l.padrao]),
    )
    return atualizarSeguranca(atorDe(req), padrao)
  })
}
