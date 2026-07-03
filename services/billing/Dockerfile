FROM node:20-alpine

WORKDIR /app/services/billing

COPY services/billing/package*.json ./
RUN npm ci --only=production

COPY services/billing/src/ ./src/
COPY services/common/ /app/services/common/

CMD ["node", "src/index.js"]
