import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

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

/** Sem transporte configurado (produção, antes do SMTP): descarta, sem conteúdo no log. */
export const emailDescartado: EnviarEmail = async () => {}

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
