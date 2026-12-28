FROM node:22-slim
WORKDIR /srv/kit
COPY package.json pnpm-lock.yaml ./
COPY vendor ./vendor
RUN corepack enable && pnpm install --prod --frozen-lockfile --ignore-scripts
COPY src ./src
ENV KIT_BIND=0.0.0.0 PORT=4600
USER node
EXPOSE 4600
CMD ["node", "src/main.ts"]
