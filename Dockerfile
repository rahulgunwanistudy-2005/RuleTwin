FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev

COPY src ./src
COPY services ./services
COPY scripts ./scripts
COPY public ./public
COPY data ./data
COPY packages ./packages
COPY templates ./templates

RUN mkdir -p /data && chown -R node:node /app /data

ENV PORT=8787 \
    DATABASE_PATH=/data/ruletwin.db \
    PUBLIC_DEMO_MODE=false \
    SIMULATION_EMBEDDED_WORKER=true

USER node
VOLUME ["/data"]
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8787/api/health || exit 1

CMD ["node", "src/server.js"]
