FROM node:22-alpine

WORKDIR /app
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/package.json
COPY apps/api/package.json apps/api/package.json
COPY packages/tools/package.json packages/tools/package.json
COPY packages/design-tokens/package.json packages/design-tokens/package.json

RUN pnpm install --frozen-lockfile

COPY apps/web apps/web
COPY apps/api apps/api
COPY packages/tools packages/tools
COPY packages/design-tokens packages/design-tokens
# next.config.mjs imports the old-JEVES_-name check from scripts/.
COPY scripts/legacy-env-guard.mjs scripts/

RUN pnpm --filter @eunomia/web build

WORKDIR /app/apps/web
EXPOSE 3000
CMD ["pnpm", "start"]
