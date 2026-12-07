# Carte interactive des pages du wiki (graphe.tripleperformance.fr)
FROM node:22-alpine AS front
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY src ./src
RUN npm run build:front && find public/dist -name "*.js" -o -name "*.css" | xargs gzip -k -9

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production TZ=Europe/Paris
RUN apk add --no-cache tzdata
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server.mjs ./
COPY build ./build
COPY public ./public
COPY --from=front /app/public/dist ./public/dist
RUN mkdir -p /app/public/data && chown -R node:node /app/public/data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "server.mjs"]
