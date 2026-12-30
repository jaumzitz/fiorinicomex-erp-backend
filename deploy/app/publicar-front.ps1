<#
  Publica o build do front no servidor (manual, do seu computador).
  Uso (PowerShell, na pasta do repositório do front, DEPOIS de `npm run build`):
      powershell -File ..\fiorinicomex-erp-backend\deploy\app\publicar-front.ps1 -Servidor IP_DO_VPS -Ambiente dev
  -Ambiente: dev (padrão) ou prod.

  ATENÇÃO: o front só vai ao ar com a autenticação REAL integrada. O login mock
  aceita qualquer senha (docs/08, seção 6). Veja docs/pendencias-front.md.
#>
param(
  [Parameter(Mandatory)][string]$Servidor,
  [ValidateSet('dev','prod')][string]$Ambiente = 'dev',
  [string]$Chave = "$HOME\.ssh\netuno_deploy",
  [string]$Dist = '.\dist'
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path (Join-Path $Dist 'index.html'))) { throw "Sem $Dist\index.html. Rode npm run build antes." }
$pasta = if ($Ambiente -eq 'prod') { '/srv/netuno' } else { '/srv/netuno-dev' }
$novo = "$pasta/front.novo"
ssh -i $Chave "deploy@$Servidor" "rm -rf $novo && mkdir -p $novo"
scp -i $Chave -r "$Dist\*" "deploy@${Servidor}:$novo/"
# O Caddy enxerga a pasta $pasta/front por montagem: troca-se o CONTEÚDO, nunca a
# pasta. A versão anterior fica em front.antigo para voltar.
ssh -i $Chave "deploy@$Servidor" "rm -rf $pasta/front.antigo && cp -a $pasta/front $pasta/front.antigo && find $pasta/front -mindepth 1 -delete && cp -a $novo/. $pasta/front/ && rm -rf $novo"
Write-Host "Front publicado em $Ambiente. Versão anterior em $pasta/front.antigo."
