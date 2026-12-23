# Node.js 22 on Alpine Linux, pinned by digest: the sha256 value is the content
# fingerprint of one exact published image, so a rebuild gets the same base
# even after the `22-alpine` tag moves to a newer one. The tag stays in front
# for readers; Docker uses the digest. This digest is the multi-platform index
# (one entry per processor type) of a `22-alpine` rebuild that Dependabot
# proposed in PR #193 (December 2026), replacing the Node.js 22.24.0 index
# listed on 14 December 2026 in github.com/docker-library/repo-info, file
# repos/node/remote/22-alpine.md. To update: take the new digest from that
# file (or `docker buildx imagetools inspect node:22-alpine`) and change it in
# both Dockerfiles together (apps/web/Dockerfile uses the same base).
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400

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

# The folders the API writes to at run time are the only ones the app's user
# may change; everything else, code and installation settings alike, stays
# owned by root, so the running app cannot rewrite it.
# - apps/api/data: the file stores used when no database is set (approvals,
#   traces, the policy audit log and its lock, spend ledger and others; see
#   the DEFAULT_*_PATH values in src/server.ts). Production refuses to start
#   without a database unless EUNOMIA_ALLOW_FILE_STORES=on, but the compose
#   demo uses these files.
# - clients/<installation>/labels, experiments and datasets: the only places
#   under clients/ the API writes to, all from the developer view (off in
#   production): saved labels, experiments, and rows added to a scored
#   dataset (src/dev/labels.ts, src/dev/experiments.ts,
#   src/scoring/rows-from-turns.ts). Each installation's other files
#   (instance.json, tools.json, corpus/, records/ and the rest) are only read,
#   so they stay root's. These three are made here for every installation,
#   empty where the copy had none, and given to the app's user. Chosen over
#   pointing EUNOMIA_CLIENTS_DIR at a writable folder, because that setting
#   moves the whole clients/ folder, read-only files included.
# tsx (which runs the TypeScript) keeps its compile cache in /tmp, which every
# user may write to, so it needs nothing here.
# `node` is the unprivileged user and group (id 1000) that the base image
# creates for exactly this purpose.
RUN mkdir -p apps/api/data \
  && for installation in clients/*/; do \
       for folder in labels experiments datasets; do \
         mkdir -p "$installation$folder" && chown -R node:node "$installation$folder"; \
       done; \
     done \
  && chown -R node:node apps/api/data

WORKDIR /app/apps/api
EXPOSE 8787

# The release stamp: which commit this image was built from. A build argument
# (ARG) is a value handed to `docker build` with `--build-arg NAME=value`; it
# exists only while the image is built, so ENV copies it into the image's
# settings, where the running API reads it. src/trace/versions.ts writes
# EUNOMIA_RELEASE on every turn's trace as `release`, so any trace names the
# commit that answered it. CI passes the full git commit id; a build without
# the argument (a plain `docker build`) gets "dev", the same value the API
# uses when the setting is unset. docker-compose.yml passes the shell's
# EUNOMIA_RELEASE, or "dev". Whoever runs the image can still override it with
# an ordinary environment variable. Declared this late on purpose: Docker
# rebuilds every step after the first one that uses a build argument whose
# value changed, so the install and copies above stay cached between commits.
ARG EUNOMIA_RELEASE=dev
# When the image was built, as an RFC 3339 time (for example
# 2026-12-14T09:30:00Z); CI passes it, a local build leaves it empty.
ARG EUNOMIA_CREATED=""
ENV EUNOMIA_RELEASE=${EUNOMIA_RELEASE}

# OCI image labels: name=value notes stored in the image itself, under names
# from the Open Container Initiative's shared standard, so registries and
# scanners can read them (`docker image inspect` shows them). revision: the
# commit (the same value as EUNOMIA_RELEASE); source: where the code lives;
# created: when the image was built. Labels change nothing at run time.
LABEL org.opencontainers.image.revision="${EUNOMIA_RELEASE}" \
  org.opencontainers.image.source="https://github.com/IcodeNet/enterprise-sovereign-hub" \
  org.opencontainers.image.created="${EUNOMIA_CREATED}"

# Production by default. This turns on the start-up checks that refuse unsafe
# settings (no database, the published demo sign-in tokens, and others:
# docs/industrialisation/18-e10-deployment-inventory.md, section 1.3) and turns
# the developer tools off. Set after `pnpm install` on purpose: with
# NODE_ENV=production pnpm would skip the development packages, and the API
# runs through tsx, which is one. The local demo (docker-compose.yml) sets
# NODE_ENV=development to keep its demo tokens and file stores.
ENV NODE_ENV=production

# Run as a normal user, not root (USER sets which user the app runs as inside
# the container). A number, not the name `node`, so a platform that refuses
# to start root containers (for example Kubernetes' runAsNonRoot) can check it
# without reading the image's list of users. 1000:1000 is the user and group
# id of `node` in the base image.
USER 1000:1000

# HEALTHCHECK: a command Docker runs inside the container every so often; if
# it fails `retries` times in a row the container is marked unhealthy, so a
# platform can restart it. It asks the API's liveness route, GET /health, with
# Node's own fetch, so no extra package (curl, wget) is needed. Timings:
# - start-period 30s: failures in the first 30 seconds do not count, while
#   tsx compiles the TypeScript and the stores connect;
# - interval 30s and retries 3: an API that stops answering is marked
#   unhealthy after about 90 seconds;
# - timeout 5s: one check that takes longer counts as a failure.
# It reads PORT the same way src/server.ts does (8787 when unset).
HEALTHCHECK --start-period=30s --interval=30s --timeout=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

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
