FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.ts ./
COPY web ./web
COPY worker ./worker
COPY server ./server
RUN npm run build && npx esbuild server/main.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/server.mjs \
 && npx esbuild server/jobs.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/jobs.mjs

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
# Company sign-up approval builds each new company's tables from the migrations (server/schema.ts).
COPY migrations ./migrations
EXPOSE 8080
CMD ["node", "dist/server.mjs"]
