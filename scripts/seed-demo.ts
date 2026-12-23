// Carrega os dados de demonstração (mock do front) no banco de DESENVOLVIMENTO.
// Uso: npm run seed:demo
// Recusa produção, host remoto, banco de teste e banco que já tenha processos
// ou empresas. Sem anexos (arquivos entram na Etapa 4).
import { criarBanco } from '../src/banco/conexao.js'
import { nomeDoBanco, urlBanco } from '../src/banco/url.js'
import { ErroSeed, exigirAmbienteDeDesenvolvimento, semearDemo } from './demo/semear.js'

let codigo = 0
try {
  exigirAmbienteDeDesenvolvimento()
  const db = criarBanco({ url: urlBanco({ papel: 'app' }), max: 2 })
  try {
    const r = await semearDemo(db)
    console.log(
      `Dados de demonstração gravados em ${nomeDoBanco({ teste: false })}: ${r.empresas} empresas, ${r.processos} processos, ${r.usuarios} usuários sem acesso.`,
    )
  } finally {
    await db.destroy()
  }
} catch (e) {
  console.error(e instanceof ErroSeed ? e.message : 'Falha ao gravar os dados de demonstração.')
  codigo = 1
}
process.exit(codigo)
