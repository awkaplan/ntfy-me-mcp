FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm ci
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/build ./build
RUN mkdir /data && chown node:node /data
ENV HOST=0.0.0.0 PORT=8080 DATABASE_PATH=/data/callbacks.sqlite
EXPOSE 8080
USER node
CMD ["node", "build/index.js"]
