#!/bin/bash
# Executado pela imagem oficial do PostgreSQL só quando o volume está vazio.
# Não imprime senhas: elas ficam no ambiente e o psql as lê com \getenv.
set -euo pipefail
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -f /preparacao/preparar-banco-producao.sql
