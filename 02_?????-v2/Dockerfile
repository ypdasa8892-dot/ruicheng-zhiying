# syntax=docker/dockerfile:1
FROM node:24-alpine

# node:sqlite 需要 Node >= 22.5，24-alpine 已内置
WORKDIR /app

ENV NODE_ENV=production \
    PORT=5770 \
    HOST=0.0.0.0 \
    DATA_DIR=/data

COPY package.json ./
COPY package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server ./server
COPY public ./public
COPY scripts ./scripts

RUN mkdir -p /data \
    && addgroup -S app && adduser -S -G app app \
    && chown -R app:app /app /data

USER app
VOLUME ["/data"]
EXPOSE 5770

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||5770)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/index.js"]
