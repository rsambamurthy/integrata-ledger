# Integrata Ledger: the API and the screens. Needs DATABASE_URL at runtime; migrations run on start.
FROM node:22-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web ./
RUN npm run build

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY drizzle.config.ts ./
COPY server server
COPY drizzle drizzle
RUN npm run build

FROM node:22-slim
WORKDIR /app
ARG APP_VERSION=dev
ENV NODE_ENV=production PORT=4100 APP_VERSION=${APP_VERSION}
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/drizzle drizzle
COPY --from=web /web/dist web/dist
USER node
EXPOSE 4100
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4100)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
LABEL org.opencontainers.image.title="Integrata Ledger" org.opencontainers.image.vendor="Integratatech.ai Pvt Ltd" org.opencontainers.image.version="${APP_VERSION}"
CMD ["node", "server/dist/main.js"]
