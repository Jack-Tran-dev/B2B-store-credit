FROM node:20-alpine
RUN apk add --no-cache openssl

EXPOSE 3000

WORKDIR /app

ENV NODE_ENV=production

COPY package.json package-lock.json* ./

# Install ALL deps (incl. dev) so the Remix/Vite build can run, then prune to
# production-only after building. Building with --omit=dev fails because vite
# and the build tooling live in devDependencies.
RUN npm ci && npm cache clean --force
# Remove CLI packages since we don't need them in production by default.
# Remove this line if you want to run CLI commands in your container.
RUN npm remove @shopify/cli

COPY . .

RUN npm run build

RUN npm prune --omit=dev

CMD ["npm", "run", "docker-start"]
