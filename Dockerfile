# Single service: builds the web UI, then runs the daemon, which serves the UI and the API.
FROM node:20-bookworm

RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Web UI build
COPY web/package*.json web/
RUN cd web && npm ci
COPY web/ web/
RUN cd web && npm run build

# Daemon (run with tsx, which is a devDependency, so all deps are installed)
COPY daemon/package*.json daemon/
RUN cd daemon && npm ci
COPY daemon/ daemon/

# The commit engine sets its own git identity, so no global git config is needed.
ENV ADAPTER=simulator \
    DATA_DIR=/tmp/house-data \
    WEB_DIST=/app/web/dist \
    PORT=4000 \
    NODE_ENV=production

RUN mkdir -p /tmp/house-data && chown -R node:node /tmp/house-data
USER node

EXPOSE 4000
WORKDIR /app/daemon
CMD ["node_modules/.bin/tsx", "src/index.ts"]