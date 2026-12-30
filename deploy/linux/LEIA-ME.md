# Linux do servidor (entrega 1)

Prepara o Ubuntu do VPS: usuário administrador, SSH só por chave, firewall,
fail2ban, atualizações automáticas, swap e logs. Docker, Caddy e o resto vêm
nas próximas entregas.

## Escolha do sistema

**Ubuntu Server 26.04 LTS** ("Resolute Raccoon", lançado em 2026-04-23,
suporte padrão até 2031). A Hostinger oferece o modelo "Ubuntu 26.04" puro, e o
Docker Engine tem repositório oficial para ele. O 24.04 LTS também serve e os
scripts rodam nos dois; use o 24.04 só se o 26.04 não aparecer na contratação.

No painel, escolha o modelo **Ubuntu puro**: sem painel de controle (CloudPanel,
1Panel etc.) e sem o modelo "com Docker" (o Docker será instalado na entrega 3,
pelo repositório oficial, com rotação de logs).

## Antes de contratar/primeiro acesso

1. Conta Hostinger com **2FA** ligado.
2. No seu computador (PowerShell), crie uma chave só para este servidor:

   ```powershell
   ssh-keygen -t ed25519 -f $HOME\.ssh\netuno_vps -C "netuno-vps"
   ```

   Use uma frase-senha. Guarde a privada (`netuno_vps`); a que vai ao servidor
   é a pública (`netuno_vps.pub`). A privada nunca sai do seu computador.
3. Na contratação, escolha data center no **Brasil**, o modelo Ubuntu acima e,
   se o painel pedir, cole a chave **pública**. Anote o IP.

## Passos

**1. Primeiro acesso** (a Hostinger entrega acesso como `root`, por chave ou
pelo console do painel):

```powershell
ssh -i $HOME\.ssh\netuno_vps root@IP_DO_VPS
```

**2. Rodar o script** (copie-o para o servidor ou use `git clone`):

```bash
sudo bash 01-preparar-servidor.sh netuno 'ssh-ed25519 AAAA... netuno-vps'
```

Troque `netuno` pelo nome de usuário que preferir e cole a chave pública
inteira. Mantenha esta sessão aberta.

**3. Aplicar o SSH com segurança.** Com a sessão do passo 1 ainda aberta, em
outro terminal:

```powershell
ssh -i $HOME\.ssh\netuno_vps netuno@IP_DO_VPS
```

Só se o login funcionar, na sessão `root`:

```bash
systemctl reload ssh
```

Depois do reload, confirme que o `root` já não entra por SSH. Se algo der
errado, o **console do painel da Hostinger** (VPS > Console) continua dando
acesso: saiba abri-lo antes de mexer.

**4. Conferir:**

```bash
sudo bash 02-verificar-servidor.sh netuno
sudo ufw status verbose
sudo fail2ban-client status sshd
```

Tudo deve sair `[ok]`. As portas escutando fora do loopback devem ser só 22
(e, depois do Caddy, 80 e 443).

## O que o script faz

| Item | Efeito |
|---|---|
| Usuário | `adduser` sem senha, no grupo `sudo` com `NOPASSWD` (a barreira é a chave) |
| SSH | `/etc/ssh/sshd_config.d/10-netuno.conf`: sem root, sem senha, só o usuário, 3 tentativas |
| ufw | nega entrada; libera 22 (com limite de tentativas), 80 e 443 |
| fail2ban | bane por 1 h após 4 falhas em 10 min no SSH |
| Atualizações | segurança automática; reinicia às 04:00 só se necessário e sem usuário logado |
| Swap | arquivo de 2 GB, `swappiness=10` |
| Logs | journald limitado a 500 MB / 30 dias |
| Fuso | `America/Sao_Paulo` |

## Notas

- O firewall do **painel da Hostinger** é a segunda camada: crie regras para
  22, 80 e 443 também lá (entrega 2). O `ufw` sozinho não protege portas
  publicadas pelo Docker; por isso só o Caddy publicará portas.
- O reinício automático derruba o ERP por ~1 minuto de madrugada. O compose
  terá `restart: unless-stopped` (entrega 3) para tudo voltar sozinho.
- Restrição de acesso por rede (IP, VPN) **não** foi aplicada: é a análise da
  entrega 2, para você decidir.
- A automação do GitHub Actions usará um usuário de deploy separado, sem
  `sudo` (entrega 4); o administrador acima é só para você.
