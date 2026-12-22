FROM node:20-alpine

WORKDIR /app

# Зависимости сервера
COPY server/package*.json ./
RUN npm ci --omit=dev

# Код: сервер и клиент (сервер раздаёт клиент как статику)
COPY server/ ./server/
COPY client/ ./client/

ENV PORT=8080
EXPOSE 8080

CMD ["node", "server/server.js"]
