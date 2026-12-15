FROM node:24-trixie-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src/ ./src/
RUN npm run build && npm prune --omit=dev

FROM node:24-trixie-slim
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
EXPOSE 3000
CMD ["node", "dist/index.js"]
