FROM node:22-slim

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY data ./data

ENV NODE_ENV=production
ENV PORT=3000
ENV DB_PATH=/data/twiggy.db

VOLUME ["/data"]
EXPOSE 3000

# Seed only if the persistent database does not yet contain restaurants.
CMD ["sh", "-c", "mkdir -p /data && node -e \"const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.env.DB_PATH);const t=db.prepare(\\\"SELECT name FROM sqlite_master WHERE type='table' AND name='restaurants'\\\").get();const n=t?db.prepare('SELECT count(*) c FROM restaurants').get().c:0;process.exit(n>0?0:1)\" || ./node_modules/.bin/tsx src/seed.ts && exec ./node_modules/.bin/tsx src/server.ts"]
