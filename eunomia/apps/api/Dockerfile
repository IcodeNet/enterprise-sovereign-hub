FROM node:22-alpine

WORKDIR /app
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
# The client is only used by a test; its package.json keeps the lockfile install matching.
COPY packages/client/package.json packages/client/package.json
COPY packages/design-tokens/package.json packages/design-tokens/package.json
COPY packages/knowledge/package.json packages/knowledge/package.json
COPY packages/pipeline/package.json packages/pipeline/package.json
COPY packages/savings-engine/package.json packages/savings-engine/package.json
COPY packages/tools/package.json packages/tools/package.json

# Only the API and the workspace packages it imports.
RUN pnpm install --frozen-lockfile --filter @eunomia/api...

COPY apps/api apps/api
COPY packages/design-tokens packages/design-tokens
COPY packages/knowledge packages/knowledge
COPY packages/pipeline packages/pipeline
COPY packages/savings-engine packages/savings-engine
COPY packages/tools packages/tools
# The installation layers the API reads as it starts: the domain packs and
# each platform's settings, corpus and tools (docs/installation-extraction.md).
COPY domains domains
COPY clients clients
# The start command preloads the old-JEVES_-name check from scripts/.
COPY scripts/legacy-env-guard.mjs scripts/legacy-env-guard-preload.mjs scripts/

WORKDIR /app/apps/api
EXPOSE 8787
# Start Node directly, the same command as `pnpm start` without pnpm in front.
# A platform stops a container by sending SIGTERM (a signal: the operating
# system's "please stop" message) to the container's first process, then
# SIGKILL (stop now, no tidying up) after a grace period. With `pnpm start` as
# the first process, pnpm passes SIGTERM on but exits at once itself, with
# code 1 (checked with pnpm 11); when a container's first process exits, every
# other process in it is killed, so the API's close steps were cut short and
# the stop looked like a failure. Here Node is the first process: it receives
# the signal, closes gracefully (src/shared/graceful-stop.ts) and exits 0. The
# exec form (a JSON list, no shell) keeps a shell from sitting in between.
# Keep it in step with "start" in package.json.
CMD ["node", "--import", "../../scripts/legacy-env-guard-preload.mjs", "--import", "tsx", "src/server.ts"]
