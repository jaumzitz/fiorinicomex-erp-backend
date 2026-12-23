import { createHash } from 'node:crypto'

/**
 * Bloqueio progressivo por conta no login (docs/06, seção 2.1), além do limite
 * por IP do Better Auth. Em memória: vale para uma instância só (o VPS roda
 * uma) e zera ao reiniciar. A chave é o hash do e-mail, nunca o e-mail.
 *
 * A partir da 5ª falha seguida, o bloqueio dura 1 min e dobra a cada nova
 * falha, até 60 min. Um login correto zera a conta.
 */
export class TentativasLogin {
  private readonly mapa = new Map<string, { falhas: number; bloqueadoAte: number; ultima: number }>()

  private readonly agora: () => number
  private readonly limite: number

  constructor(agora: () => number = Date.now, limite = 5) {
    this.agora = agora
    this.limite = limite
  }

  private chave(email: string) {
    return createHash('sha256').update(email.trim().toLowerCase()).digest('hex')
  }

  /** Segundos até poder tentar de novo; 0 se liberado. */
  espera(email: string): number {
    const e = this.mapa.get(this.chave(email))
    if (!e) return 0
    const resta = e.bloqueadoAte - this.agora()
    return resta > 0 ? Math.ceil(resta / 1000) : 0
  }

  falhou(email: string) {
    const agora = this.agora()
    this.limpar(agora)
    const k = this.chave(email)
    const e = this.mapa.get(k) ?? { falhas: 0, bloqueadoAte: 0, ultima: agora }
    e.falhas += 1
    e.ultima = agora
    if (e.falhas >= this.limite) {
      const minutos = Math.min(60, 2 ** (e.falhas - this.limite))
      e.bloqueadoAte = agora + minutos * 60_000
    }
    this.mapa.set(k, e)
  }

  acertou(email: string) {
    this.mapa.delete(this.chave(email))
  }

  /** Esquece contas sem falha há mais de 2 h. */
  private limpar(agora: number) {
    if (this.mapa.size < 1000) return
    for (const [k, e] of this.mapa) if (agora - e.ultima > 2 * 3600_000) this.mapa.delete(k)
  }
}
