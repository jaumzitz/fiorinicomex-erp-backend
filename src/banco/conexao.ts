import { CamelCasePlugin, Kysely, PostgresDialect, sql, type ColumnType, type Generated } from 'kysely'
import pg from 'pg'
import type {
  CanalParametrizacao,
  Modal,
  NumerarioStatus,
  PapelUsuario,
  PiStatus,
  SeparadorNumeroPi,
  TipoCarga,
  TipoRelacionamentoEmpresa,
  UnidadeMedida,
} from '../dominio.js'

export type { PapelUsuario }

/** `numeric` e `bigint` chegam do pg como string (sem perda); entram como número ou string. */
type Numerico = ColumnType<string, number | string, number | string>
/** `jsonb`: o pg devolve o objeto já lido; a escrita vai como texto JSON. */
type Json = ColumnType<Record<string, unknown> | null, string | null, string | null>
/** `timestamptz` que o chamador pode informar (ex.: dados de demonstração). */
type Instante = ColumnType<Date, Date | string | undefined, Date | string>

/**
 * Tipos das tabelas usadas pelo código. O `CamelCasePlugin` converte para o
 * `snake_case` do banco. As `auth*` são do Better Auth (que acessa por conta
 * própria); só o necessário delas aparece aqui. `date` chega como string
 * `YYYY-MM-DD` (ver `tipos` abaixo).
 */
export interface Banco {
  usuarios: {
    id: Generated<string>
    nome: string
    email: string
    cargo: string | null
    criadoEm: Instante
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
    processoId: string | null
    valorAnterior: Json
    valorNovo: Json
    ipTruncado: string | null
  }
  empresas: {
    id: Generated<string>
    nomeFantasia: string
    razaoSocial: string
    estrangeira: boolean
    cnpj: string | null
    taxId: string | null
    pais: string | null
    site: string | null
    telefone: string | null
    email: string | null
    ativo: Generated<boolean>
    criadoEm: Instante
    atualizadoEm: Generated<Date>
  }
  empresaRelacionamentos: { empresaId: string; tipo: TipoRelacionamentoEmpresa }
  contatosEmpresa: {
    id: Generated<string>
    empresaId: string
    nome: string
    telefone: string | null
    email: string | null
    ativo: Generated<boolean>
    ordem: number
  }
  empresaConfig: {
    id: Generated<string>
    nome: string
    razaoSocial: string
    cnpj: string | null
    responsavel: string | null
    endereco: string | null
    email: string | null
    telefone: string | null
    banco: string | null
    agencia: string | null
    conta: string | null
    pix: string | null
    logoHorizontalCaminho: string | null
    logoHorizontalTipoMime: string | null
    iconeCaminho: string | null
    iconeTipoMime: string | null
    atualizadoEm: Generated<Date>
  }
  preferenciasSistema: { id: Generated<string>; separadorNumeroPi: SeparadorNumeroPi }
  processos: {
    id: Generated<string>
    /** Atribuído pelo gatilho a partir da sequence `pi_numero_seq`; nunca informado pela API. */
    numero: Generated<string>
    clienteId: string
    status: Generated<PiStatus>
    modal: Modal
    fornecedorFreteId: string | null
    exportadorId: string | null
    referenciaCliente: string | null
    licencaImportacao: boolean | null
    tipoCarga: TipoCarga | null
    navio: string | null
    origem: string | null
    destino: string | null
    previsaoEmbarque: string | null
    previsaoChegada: string | null
    hblHawb: string | null
    conhecimentoEmbarque: string | null
    dataLiberacaoMapa: string | null
    dataChegada: string | null
    dataPresencaCarga: string | null
    numerarioEnviadoEm: string | null
    numerarioPagoEm: string | null
    numeroDi: string | null
    dataCi: string | null
    dataSiscargo: string | null
    dataIcms: string | null
    dataEncerramento: string | null
    canalParametrizacao: CanalParametrizacao | null
    linkTokenVersion: Generated<number>
    criadoEm: Instante
    atualizadoEm: Instante
  }
  processoFornecedoresCotados: { processoId: string; empresaId: string; ordem: number }
  processoProdutos: {
    id: Generated<string>
    processoId: string
    nome: string
    quantidade: Numerico
    unidadeMedida: UnidadeMedida
    ordem: number
  }
  numerarios: {
    id: Generated<string>
    processoId: string
    invoice: string
    cotacaoMoeda: Numerico
    status: Generated<NumerarioStatus>
  }
  tributosCatalogo: {
    id: Generated<string>
    nome: string
    ativo: Generated<boolean>
    padrao: Generated<boolean>
    ordem: Generated<number>
  }
  numerarioTributos: {
    id: Generated<string>
    numerarioId: string
    descricao: string
    valor: Numerico
    tributoCatalogoId: string | null
    ordem: number
  }
  comentarios: {
    id: Generated<string>
    processoId: string
    autor: string
    usuarioId: string | null
    texto: string
    criadoEm: Instante
    visivelNoPortal: Generated<boolean>
    estagio: PiStatus | null
    ativo: Generated<boolean>
  }
  anexos: {
    id: Generated<string>
    processoId: string
    nomeArquivo: string
    nomeOriginal: string | null
    tipoMime: string | null
    tamanhoBytes: Numerico
    enviadoEm: Generated<Date>
    visivelNoPortal: Generated<boolean>
    storagePath: string | null
  }
  configuracaoSeguranca: {
    id: Generated<string>
    otpValidadeMin: number
    sessaoLinkDuracaoMin: number
    otpTentativas: number
    otpIntervaloEnvioSeg: number
    otpEnviosPorHora: number
    linkValidadeDiasPosEncerramento: number
    atualizadoEm: Generated<Date>
    atualizadoPor: string | null
  }
  configuracaoAnexos: {
    id: Generated<boolean>
    tiposPermitidos: string[]
    tamanhoMaximoMb: number
    atualizadoEm: Generated<Date>
    atualizadoPor: string | null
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
