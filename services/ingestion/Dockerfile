FROM node:20-alpine

WORKDIR /app/services/ingestion

COPY services/ingestion/package*.json ./
RUN npm ci --only=production

COPY services/ingestion/src/ ./src/
COPY services/common/ /app/services/common/

COPY adapters/ /app/adapters/

EXPOSE 3000

CMD ["node", "src/index.js"]
