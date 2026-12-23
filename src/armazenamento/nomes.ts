// Nome de arquivo enviado pelo usuário: dado hostil. Vira só metadado de
// exibição; o nome em disco é sempre gerado pelo servidor (UUID).

const RESERVADOS_WINDOWS = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i
// Controles, DEL/C1, espaço de largura zero, marcas e sobreposições de direção
// (U+202E inverte "fdp.exe") e BOM.
const INVISIVEIS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g

export const TAMANHO_MAXIMO_NOME = 150

/** Só o último componente, sem caracteres de controle ou perigosos; nunca vazio. */
export function sanitizarNome(bruto: string): string {
  let nome = bruto.normalize('NFC').replace(INVISIVEIS, '')
  nome = nome.split(/[\\/]/).pop() ?? ''
  nome = nome
    .replace(/[<>:"|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
  if (nome.length > TAMANHO_MAXIMO_NOME) {
    const i = nome.lastIndexOf('.')
    const ext = i > 0 && nome.length - i <= 12 ? nome.slice(i) : ''
    nome = Array.from(nome.slice(0, i > 0 && ext ? i : nome.length))
      .slice(0, TAMANHO_MAXIMO_NOME - ext.length)
      .join('')
      .trimEnd()
      .concat(ext)
  }
  if (!nome) return 'arquivo'
  return RESERVADOS_WINDOWS.test(nome) ? `_${nome}` : nome
}

/** `Content-Disposition` seguro: nome ASCII de reserva + `filename*` (RFC 6266 / 5987). */
export function cabecalhoDisposicao(tipo: 'attachment' | 'inline', nome: string): string {
  const ascii = nome.replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, TAMANHO_MAXIMO_NOME) || 'arquivo'
  const utf8 = encodeURIComponent(nome).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `${tipo}; filename="${ascii}"; filename*=UTF-8''${utf8}`
}
