<#
  Prepara o PostgreSQL local: roles netuno_migrador, netuno_app e
  netuno_portal_leitura, e os bancos netuno_dev e netuno_test.

  Rode você mesmo, na raiz do repositório:
      powershell -ExecutionPolicy Bypass -File scripts\preparar-banco.ps1

  Antes: copie .env.example para .env e preencha as três senhas
  (NETUNO_MIGRADOR_SENHA, NETUNO_APP_SENHA, NETUNO_PORTAL_SENHA).
  O psql vai pedir a senha do superusuário (postgres). Este script lê só as
  variáveis do banco do .env e as passa ao psql por ambiente; não imprime
  nenhuma delas.
#>
param(
  [string]$Superusuario = 'postgres',
  [string]$ServidorBanco = '',
  [string]$Porta = ''
)
$ErrorActionPreference = 'Stop'
$raiz = Split-Path -Parent $PSScriptRoot
$arquivoEnv = Join-Path $raiz '.env'
if (-not (Test-Path $arquivoEnv)) { throw 'Crie o .env a partir de .env.example e preencha as senhas.' }

$permitidas = 'NETUNO_MIGRADOR_SENHA','NETUNO_APP_SENHA','NETUNO_PORTAL_SENHA','DB_NOME','DB_NOME_TESTE','DB_HOST','DB_PORT'
$valores = @{}
foreach ($linha in Get-Content -Encoding UTF8 $arquivoEnv) {
  if ($linha -match '^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$' -and $permitidas -contains $Matches[1]) {
    $nome = $Matches[1]; $valor = $Matches[2]
    if ($valor.Length -ge 2 -and $valor[0] -eq $valor[-1] -and ($valor[0] -eq '"' -or $valor[0] -eq "'")) {
      $valor = $valor.Substring(1, $valor.Length - 2)
    }
    $valores[$nome] = $valor
  }
}
foreach ($n in 'NETUNO_MIGRADOR_SENHA','NETUNO_APP_SENHA','NETUNO_PORTAL_SENHA') {
  if (-not $valores[$n]) { throw "Preencha $n no .env." }
}
if (@($valores['NETUNO_MIGRADOR_SENHA'], $valores['NETUNO_APP_SENHA'], $valores['NETUNO_PORTAL_SENHA'] | Select-Object -Unique).Count -ne 3) {
  throw 'Use uma senha diferente para cada role.'
}
foreach ($n in 'DB_NOME','DB_NOME_TESTE') {
  if ($valores[$n] -and $valores[$n] -notmatch '^[a-z_][a-z0-9_]*$') { throw "$n inválido (use minúsculas, números e _)." }
}
foreach ($n in $valores.Keys) { Set-Item -Path "Env:$n" -Value $valores[$n] }

$psql = (Get-Command psql -ErrorAction SilentlyContinue).Source
if (-not $psql) {
  $psql = Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin\psql.exe' -ErrorAction SilentlyContinue |
    Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $psql) { throw 'psql não encontrado. Ponha o psql no PATH.' }

if (-not $ServidorBanco) { $ServidorBanco = if ($valores['DB_HOST']) { $valores['DB_HOST'] } else { 'localhost' } }
if (-not $Porta) { $Porta = if ($valores['DB_PORT']) { $valores['DB_PORT'] } else { '5432' } }

& $psql -h $ServidorBanco -p $Porta -U $Superusuario -d postgres -v ON_ERROR_STOP=1 -f (Join-Path $raiz 'db\preparacao\preparar-banco.sql')
if ($LASTEXITCODE -ne 0) { throw "psql terminou com erro ($LASTEXITCODE)." }
