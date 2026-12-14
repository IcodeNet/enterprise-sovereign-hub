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
# Start Next.js with Node directly, not `pnpm start`. As the container's first
# process, pnpm passes SIGTERM (the platform's "please stop" signal) on but
# exits at once with code 1, and the container ends with it, cutting Next.js
# off. Next.js closes on SIGTERM itself. The design tokens that `pnpm start`
# would rebuild first were already built by the build step above.
CMD ["node", "node_modules/next/dist/bin/next", "start"]
