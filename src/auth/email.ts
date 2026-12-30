import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import nodemailer from 'nodemailer'

export type TipoEmail = 'redefinicao_senha' | 'convite'

export interface EmailParaEnviar {
  tipo: TipoEmail
  para: string
  assunto: string
  /** Pode conter link com token: nunca vai para log. */
  texto: string
}

export type EnviarEmail = (email: EmailParaEnviar) => Promise<void>

/**
 * Transporte de desenvolvimento: grava o e-mail em arquivo, numa pasta
 * ignorada pelo git (`tmp/`). O corpo (com o token) nunca passa pelo log, e o
 * nome do arquivo não traz o endereço.
 */
export function emailEmArquivo(pasta: string): EnviarEmail {
  const dir = path.resolve(pasta)
  return async (email) => {
    await mkdir(dir, { recursive: true })
    const nome = `${new Date().toISOString().replace(/[:.]/g, '-')}-${email.tipo}-${randomUUID().slice(0, 8)}.txt`
    await writeFile(path.join(dir, nome), `Para: ${email.para}\nAssunto: ${email.assunto}\n\n${email.texto}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    })
  }
}

/**
 * Descarta a mensagem. Só para scripts administrativos (criar admin, resgate), que
 * nunca disparam e-mail. A API em produção exige SMTP e não usa isto.
 */
export const emailDescartado: EnviarEmail = async () => {}

export interface ConfigSmtp {
  host: string
  port: number
  usuario: string
  senha: string
  remetenteNome: string
  remetenteEndereco: string
  /** `starttls` (587, atualização obrigatória) ou `implicito` (465). Texto puro não existe. */
  modoTls: 'starttls' | 'implicito'
  /** Só para testes (CA do servidor falso). A verificação do certificado nunca é desligada. */
  tlsCa?: string
}

/** Códigos genéricos de falha: nada de endereço, link ou resposta do servidor. */
export type CodigoFalhaEmail = 'DESTINATARIO_INVALIDO' | 'CONEXAO' | 'TLS' | 'AUTENTICACAO' | 'TEMPO_ESGOTADO' | 'REJEITADO' | 'DESCONHECIDO'

export class FalhaEmail extends Error {
  readonly codigo: CodigoFalhaEmail
  constructor(codigo: CodigoFalhaEmail) {
    super(`falha no envio de e-mail: ${codigo}`)
    this.name = 'FalhaEmail'
    this.codigo = codigo
  }
}

// Sem espaço, CR/LF, aspas, ângulos, vírgula, ponto e vírgula nem controle: nada que
// permita acrescentar cabeçalho ou destinatário.
const ENDERECO = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?\.[A-Za-z]{2,}$/

export function enderecoValido(v: string): boolean {
  return v.length <= 254 && ENDERECO.test(v) && !v.includes('..')
}

function classificar(erro: unknown): CodigoFalhaEmail {
  const c = (erro as { code?: unknown } | null)?.code
  switch (c) {
    case 'EAUTH':
      return 'AUTENTICACAO'
    case 'ETIMEDOUT':
    case 'ETIMEOUT':
      return 'TEMPO_ESGOTADO'
    case 'ECONNECTION':
    case 'ESOCKET':
    case 'ECONNREFUSED':
    case 'ENOTFOUND':
    case 'EDNS':
      return 'CONEXAO'
    case 'ETLS':
      return 'TLS'
    case 'EENVELOPE':
    case 'EMESSAGE':
      return 'REJEITADO'
    default:
      return 'DESCONHECIDO'
  }
}

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** HTML mínimo: texto escapado, parágrafos e links http(s). Sem imagem, script ou estilo. */
export function htmlDoTexto(texto: string): string {
  const paragrafos = texto.split(/\n{2,}/).map((p) =>
    esc(p)
      .replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`)
      .replace(/\n/g, '<br>'),
  )
  return `<!doctype html><html lang="pt-BR"><body>${paragrafos.map((p) => `<p>${p}</p>`).join('')}</body></html>`
}

/**
 * Transporte SMTP real. TLS sempre: STARTTLS obrigatório (a conexão em texto puro é
 * recusada, sem rebaixar) ou TLS implícito; o certificado do servidor é verificado.
 * Falha vira `FalhaEmail` com código genérico, sem nenhum dado da mensagem.
 */
export function emailSmtp(cfg: ConfigSmtp, aoFalhar?: (codigo: CodigoFalhaEmail) => void): EnviarEmail {
  const transporte = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.modoTls === 'implicito',
    requireTLS: true,
    ignoreTLS: false,
    auth: { user: cfg.usuario, pass: cfg.senha },
    tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2', servername: cfg.host, ...(cfg.tlsCa ? { ca: cfg.tlsCa } : {}) },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
    debug: false,
  })
  const de = { name: cfg.remetenteNome.replace(/[\r\n"<>]/g, ' '), address: cfg.remetenteEndereco }
  return async (email) => {
    try {
      if (!enderecoValido(email.para)) throw new FalhaEmail('DESTINATARIO_INVALIDO')
      await transporte.sendMail({
        from: de,
        to: email.para,
        subject: email.assunto.replace(/[\r\n]+/g, ' '),
        text: email.texto,
        html: htmlDoTexto(email.texto),
      })
    } catch (erro) {
      const codigo = erro instanceof FalhaEmail ? erro.codigo : classificar(erro)
      aoFalhar?.(codigo)
      throw new FalhaEmail(codigo)
    }
  }
}

export function textoRedefinicao(url: string): { assunto: string; texto: string } {
  return {
    assunto: 'Netuno ERP: redefinição de senha',
    texto: `Recebemos um pedido para redefinir a senha da sua conta.\n\nUse este link (válido por 1 hora):\n${url}\n\nSe você não pediu, ignore esta mensagem.`,
  }
}

export function textoConvite(url: string): { assunto: string; texto: string } {
  return {
    assunto: 'Netuno ERP: convite de acesso',
    texto: `Você foi convidado para o Netuno ERP.\n\nDefina sua senha por este link:\n${url}`,
  }
}
