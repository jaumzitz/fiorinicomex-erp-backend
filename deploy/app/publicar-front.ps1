<#
  Publica o build do front no servidor (manual, do seu computador).
  Uso (PowerShell, na pasta do repositório do front, DEPOIS de `npm run build`):
      powershell -File ..\fiorinicomex-erp-backend\deploy\app\publicar-front.ps1 -Servidor IP_DO_VPS

  ATENÇÃO: o front só vai ao ar com a autenticação REAL integrada. O login mock
  aceita qualquer senha (docs/08, seção 6). Veja docs/pendencias-front.md.
#>
param(
  [Parameter(Mandatory)][string]$Servidor,
  [string]$Chave = "$HOME\.ssh\netuno_deploy",
  [string]$Dist = '.\dist'
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path (Join-Path $Dist 'index.html'))) { throw "Sem $Dist\index.html. Rode npm run build antes." }
$novo = "/srv/netuno/front.novo"
ssh -i $Chave "deploy@$Servidor" "rm -rf $novo && mkdir -p $novo"
scp -i $Chave -r "$Dist\*" "deploy@${Servidor}:$novo/"
# Troca rápida: o Caddy lê /srv/netuno/front; mantém a anterior para voltar.
ssh -i $Chave "deploy@$Servidor" "rm -rf /srv/netuno/front.antigo && mv /srv/netuno/front /srv/netuno/front.antigo && mv $novo /srv/netuno/front"
Write-Host 'Front publicado. Anterior em /srv/netuno/front.antigo.'
