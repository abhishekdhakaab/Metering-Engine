FROM node:20-alpine AS build

WORKDIR /app/services/admin-api

COPY services/admin-api/package*.json ./
COPY services/admin-api/tsconfig.json ./
RUN npm ci

COPY services/admin-api/src/ ./src/
RUN npm run build

FROM node:20-alpine

WORKDIR /app/services/admin-api

COPY services/admin-api/package*.json ./
RUN npm ci --only=production

COPY --from=build /app/services/admin-api/dist ./dist

EXPOSE 3002

CMD ["node", "dist/index.js"]
