# Imagem do Netuno ERP (API e ferramentas administrativas). Contexto: raiz do repositório.
# Alvos:
#   api         só o necessário para rodar (dependências de produção + dist)
#   ferramentas inclui tsx, dbmate e scripts/: migrações, admin:criar, admin:resgate,
#               pi:definir-proximo. Roda sob demanda (docker compose run), nunca fica no ar.
# Fixe a versão do Node (última 22.x LTS) e, depois do primeiro build bom, o digest.
ARG NODE_IMAGEM=node:22-bookworm-slim

FROM ${NODE_IMAGEM} AS dependencias
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM dependencias AS compilacao
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM ${NODE_IMAGEM} AS producao-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM ${NODE_IMAGEM} AS ferramentas
ENV NODE_ENV=production
WORKDIR /app
COPY --from=dependencias /app/node_modules ./node_modules
COPY package.json package-lock.json tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
COPY db ./db
USER node
CMD ["npm", "run", "db:status"]

FROM ${NODE_IMAGEM} AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=producao-deps /app/node_modules ./node_modules
COPY --from=compilacao /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 3000
CMD ["node", "dist/index.js"]
