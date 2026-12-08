FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY --from=shared /gemini.mjs /shared/gemini.mjs
COPY src ./src

USER node

EXPOSE 3000

CMD ["npm", "start"]