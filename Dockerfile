FROM node:22-bookworm-slim

# Python 3 is required only for scripts/import_excel.py (pure stdlib, zero pip packages)
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json server.js incidents.js ./
COPY public ./public
COPY scripts ./scripts

# Mount a Railway persistent volume at /data so csoc_daily_log.db survives redeploys
RUN mkdir -p /data

ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/data

EXPOSE 3000

CMD ["node", "server.js"]
