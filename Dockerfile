FROM node:24-trixie-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src/ ./src/
RUN npm run build && npm prune --omit=dev

FROM node:24-trixie-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/opt/playwright \
    ZHIHU_HEADED=0 \
    ZHIHU_HTTP_HOST=0.0.0.0 \
    ZHIHU_PROFILE=/var/lib/zhihu-mcp
COPY --from=build /app/node_modules ./node_modules
RUN ./node_modules/.bin/playwright install --with-deps --no-shell chromium \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/dist ./dist
COPY package.json config.json ./
RUN install -d -m 0700 -o node -g node "$ZHIHU_PROFILE"
USER node

FROM runtime AS novnc
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends novnc websockify x11vnc x11-utils xvfb \
    && rm -rf /var/lib/apt/lists/*
RUN install -d -m 1777 /tmp/.X11-unix
COPY --chmod=755 scripts/novnc-login.sh /usr/local/bin/novnc-login
USER node
EXPOSE 6080
CMD ["novnc-login"]

FROM runtime AS mcp
EXPOSE 3000
CMD ["node", "dist/index.js"]
