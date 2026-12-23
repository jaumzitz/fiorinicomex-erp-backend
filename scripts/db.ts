// Uso: npm run db:migrate [-- teste]   (idem db:rollback, db:status, db:nova <nome>)
import { executarDbmate } from '../src/banco/migracoes.js'

const [comando, ...resto] = process.argv.slice(2)
const mapa = { up: 'migrate', rollback: 'rollback', status: 'status', new: 'new' } as const
const dbmate = mapa[comando as keyof typeof mapa]
if (!dbmate) {
  console.error('Comando inválido. Use: up | rollback | status | new <nome>')
  process.exit(2)
}
const teste = resto.includes('teste')
const extra = resto.filter((a) => a !== 'teste')

try {
  process.exit(executarDbmate(dbmate, { teste, extra }).status)
} catch (e) {
  console.error((e as Error).message)
  process.exit(1)
}
