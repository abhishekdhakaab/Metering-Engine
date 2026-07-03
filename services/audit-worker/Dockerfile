FROM node:20-alpine

WORKDIR /app/services/audit-worker

COPY services/audit-worker/package*.json ./
RUN npm ci --only=production

COPY services/audit-worker/src/ ./src/
COPY services/common/ /app/services/common/

CMD ["node", "src/index.js"]
