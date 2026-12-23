// Erros da API no formato de docs/07 (seção 1.1): { codigo, mensagem, campos? }.

export interface CampoInvalido {
  campo: string
  motivo: string
}

export class ErroApi extends Error {
  readonly statusCode: number
  readonly codigo: string
  readonly campos?: CampoInvalido[]

  constructor(statusCode: number, codigo: string, mensagem: string, campos?: CampoInvalido[]) {
    super(mensagem)
    this.statusCode = statusCode
    this.codigo = codigo
    this.campos = campos
  }

  corpo() {
    return { codigo: this.codigo, mensagem: this.message, campos: this.campos }
  }
}

export const corpoErro = (codigo: string, mensagem: string) => ({ codigo, mensagem })

export const naoEncontrado = () => new ErroApi(404, 'nao_encontrado', 'Recurso não encontrado.')

export const conflito = (codigo: string, mensagem: string) => new ErroApi(409, codigo, mensagem)

export const proibido = () => new ErroApi(403, 'proibido', 'Operação não permitida para o seu papel.')

export const invalidos = (campos: CampoInvalido[]) => new ErroApi(422, 'validacao', 'Dados inválidos.', campos)

export const invalido = (campo: string, motivo: string) => invalidos([{ campo, motivo }])

/** Violação de unicidade do Postgres (código 23505), opcionalmente de uma constraint. */
export function violouUnico(erro: unknown, constraint?: string): boolean {
  const e = erro as { code?: string; constraint?: string } | null
  return e?.code === '23505' && (constraint === undefined || e.constraint === constraint)
}
