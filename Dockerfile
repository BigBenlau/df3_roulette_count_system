ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE}
WORKDIR /app
RUN mkdir -p /app/data && chown node:node /app/data
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY server.js store.js rewards.js protocol.js ./
COPY public ./public
COPY scripts ./scripts
USER node
ENV HOST=0.0.0.0 PORT=3000 DB_PATH=/app/data/df3.sqlite
EXPOSE 3000
CMD ["node","server.js"]
