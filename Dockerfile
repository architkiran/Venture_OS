# Node 22.13 or newer: node:sqlite with DatabaseSync, and no native build step anywhere.
FROM node:22-alpine

RUN apk add --no-cache tini && addgroup -S vos && adduser -S vos -G vos
WORKDIR /app

# Dependencies first, so a code change does not reinstall them.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY public ./public

# The database, uploaded files and backups all live here. Mount it, or you lose everything on restart.
RUN mkdir -p /data/files /data/backups && chown -R vos:vos /data /app
VOLUME ["/data"]

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4600 \
    VENTURE_OS_DB=/data/venture-os.db \
    VENTURE_OS_FILES=/data/files \
    VENTURE_OS_BACKUPS=/data/backups
EXPOSE 4600
USER vos

# tini reaps zombies and passes signals through, so the server's SIGTERM handler actually runs.
ENTRYPOINT ["/sbin/tini", "--"]
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4600)+'/api/health').then(r=>r.json()).then(j=>process.exit(j.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--no-warnings", "src/server.js"]
