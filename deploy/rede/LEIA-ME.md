# Rede e segurança (entrega 2)

**Decidido em 2026-12-29:** sem restrição de acesso por IP ou VPN por enquanto.
A defesa é senha + TOTP obrigatório, limite de tentativas na API, `fail2ban` no
SSH e o firewall abaixo. Se mudar de ideia (IP fixo ou VPN), é uma entrega à
parte, com o cuidado de não se trancar para fora.

O que já vem da entrega 1: `ufw` (22, 80, 443) e `fail2ban` no SSH.

## 1. Firewall do painel da Hostinger (segunda camada)

No painel do VPS, abra a seção de **Firewall**, crie um conjunto de regras e
associe ao VPS. Confira os nomes dos campos na tela, que a Hostinger muda.
Regras de entrada, protocolo TCP, origem "qualquer":

| Porta | Para quê |
|---|---|
| 22 | SSH |
| 80 | desafio HTTP do certificado e redirecionamento |
| 443 | HTTPS |

Todo o resto de entrada fica negado. Faça **depois** de confirmar que o SSH
entra pelo usuário novo (entrega 1) e mantenha uma sessão aberta ao aplicar.
Se o painel não negar o restante por padrão, adicione a regra de descarte.

## 2. DNS (domínio já está na Hostinger)

Só crie registros **novos**; não altere o WordPress, o `www`, o `@` nem os MX.

| Tipo | Nome | Valor |
|---|---|---|
| A | `netuno` | IP do VPS |
| A | `dev.netuno` | IP do VPS (ambiente de desenvolvimento) |
| A | `portal` | IP do VPS (pode criar já; o portal vem depois) |
| AAAA | `netuno` / `portal` | só se o VPS tiver IPv6 e o `ufw`/Caddy atenderem nele |
| CAA | `@` (opcional) | `0 issue "letsencrypt.org"` |

TTL baixo (300) até o certificado sair; depois pode subir. Conferir do seu PC:

```powershell
Resolve-DnsName netuno.fiorinicomex.com.br -Type A
```

O registro deve apontar para o IP do VPS antes de subir o Caddy, senão o
certificado falha e o Let's Encrypt limita as tentativas.

## 3. HTTPS e headers (Caddy)

Arquivo: [`../borda/Caddyfile`](../borda/Caddyfile). A borda (entrega 4) o
monta e passa `DOMINIO_ERP` e `EMAIL_ACME`.

- Certificado Let's Encrypt automático, HTTP→HTTPS, TLS 1.2+.
- HSTS, `nosniff`, CSP fechada (`default-src 'self'`), `frame-ancestors 'none'`,
  `Permissions-Policy` mínimo, `Referrer-Policy`. A API não envia HSTS.
- Log de acesso **sem** o parâmetro `token` e sem cookies.
- Corpo de requisição até 26 MB (anexo é 25 MB).
- `/api/*` vai para `api-prod:3000` ou `api-dev:3000` (rede `netuno_borda`); o resto é o build do front. O dev tem usuário e senha no Caddy e `noindex`.

Na primeira subida use o ambiente de homologação do Let's Encrypt (linha
`acme_ca` comentada no Caddyfile) e só depois o real.

**Pendências deste arquivo (não testado, sem Caddy nem Docker nesta máquina):**
validar com `caddy validate` e contra o build real do front (a CSP pode barrar
estilo inline ou fonte). O limite de requisições no Caddy previsto em
`docs/06` exige um plugin (`caddy-ratelimit`, imagem própria com `xcaddy`); por
ora o limite fica só na API (`@fastify/rate-limit`). Decidir na entrega 4.

## 4. Banco sem porta publicada

O PostgreSQL roda em container **no mesmo servidor**, só na rede interna do
Compose, **sem `ports:`**. Acesso administrativo por túnel SSH:

```powershell
ssh -i $HOME\.ssh\netuno_vps -L 5433:localhost:5432 netuno@IP_DO_VPS
```

(exige o Postgres preso a `127.0.0.1` no host ou `docker exec`; resolvido no
compose da entrega 4). Regra de ouro: **só o Caddy publica portas**, porque o
Docker contorna o `ufw`.

## 5. Como conferir (de fora, do seu PC)

```powershell
# só 22, 80 e 443 abertas (instale nmap, ou use Test-NetConnection)
Test-NetConnection IP_DO_VPS -Port 5432   # deve falhar
Test-NetConnection IP_DO_VPS -Port 3000   # deve falhar
Test-NetConnection IP_DO_VPS -Port 443    # deve passar
curl.exe -sI https://netuno.fiorinicomex.com.br | findstr /i "strict content-security x-content referrer"
curl.exe -sI http://netuno.fiorinicomex.com.br   # 308 para https
```

Teste de SSL por terceiros (ex.: SSL Labs) deve dar A ou A+.
