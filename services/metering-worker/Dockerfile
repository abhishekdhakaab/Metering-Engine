FROM node:20-alpine

WORKDIR /app/services/metering-worker

COPY services/metering-worker/package*.json ./
RUN npm ci --only=production

COPY services/metering-worker/src/ ./src/
COPY services/common/ /app/services/common/

COPY adapters/ /app/adapters/

CMD ["node", "src/index.js"]
