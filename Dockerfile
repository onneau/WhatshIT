FROM node:22-alpine

ENV NODE_ENV=production \
    NODE_NO_WARNINGS=1 \
    DATA_DIR=/data \
    PORT=8686

WORKDIR /app
COPY package.json server.js brand.json ./
COPY src ./src
COPY public ./public

VOLUME /data
# 8687: only for sharing lists over the internet; closed until you switch it on in the app.
EXPOSE 8686 8687

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8686/health >/dev/null || exit 1

CMD ["node", "server.js"]
