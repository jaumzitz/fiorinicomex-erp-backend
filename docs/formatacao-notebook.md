# Antes de formatar o notebook

Faça **tudo isto antes** de formatar. Sem a chave SSH privada você perde o
acesso ao VPS (restaria o console do painel da Hostinger e reinstalar a chave).

## Chaves e segredos para guardar

| O quê | Onde está | Onde guardar |
|---|---|---|
| Chave SSH **privada** do VPS | `C:\Users\<você>\.ssh\netuno_vps` | gerenciador de senhas (anexo) ou pendrive criptografado |
| Chave SSH **privada** do deploy | `C:\Users\<você>\.ssh\netuno_deploy` | gerenciador de senhas; também vai (cópia) para o segredo `VPS_SSH_KEY` do GitHub |
| Frase-senha dessa chave | só na sua cabeça | gerenciador de senhas |
| Chave pública `netuno_vps.pub` | `C:\Users\<você>\.ssh\` | junto da privada (dá para regerar, mas guarde) |
| Outras chaves em `.ssh` (GitHub etc.) | `C:\Users\<você>\.ssh\` | idem; confira o que há na pasta inteira |
| `BETTER_AUTH_SECRET` de produção | `.env` do servidor | **fora do servidor** (gerenciador de senhas). Perdê-lo invalida sessões e TOTP |
| Senhas do `.env` (migrador, app, portal, SMTP) | `.env` do servidor | gerenciador de senhas |
| Segredos TOTP / códigos de recuperação do admin | app autenticador e papel | exportar ou guardar os códigos de recuperação |
| Senha de app do Google Workspace (SMTP) | conta Google | gerenciador de senhas |
| 2FA da conta Hostinger e do GitHub | app autenticador | códigos de recuperação guardados |

**Não** coloque nada disso no repositório nem no OneDrive sem criptografia.

## Do computador

- [ ] Copiar `.ssh\` inteira para o local seguro acima.
- [ ] Anotar IP do VPS, nome do usuário admin e o domínio.
- [ ] `git status` nos dois repositórios (backend e `fiorinicomex-erp-frontend-claude`): commit e push do que está pendente.
- [ ] Copiar o `.env` local de desenvolvimento (não está no git) e `tmp/` se tiver algo útil.
- [ ] Exportar o banco local, se tiver dados que importem (`pg_dump`).
- [ ] Lembrar dos programas: Node LTS, PostgreSQL 19, Git, OpenSSH.

## Depois de formatar

1. Reinstalar o OpenSSH client, se faltar.
2. Restaurar `.ssh\netuno_vps` e ajustar permissões:

   ```powershell
   icacls $HOME\.ssh\netuno_vps /inheritance:r /grant:r "$($env:USERNAME):(R)"
   ```

3. Testar: `ssh -i $HOME\.ssh\netuno_vps <usuario>@<IP>`.
4. Clonar os repositórios e recriar o `.env` de desenvolvimento.

Se perder a chave sem backup: entrar pelo **console do painel da Hostinger**,
gerar uma chave nova e colocar a pública em `~/.ssh/authorized_keys`.
