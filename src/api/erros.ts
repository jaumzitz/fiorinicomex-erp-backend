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
