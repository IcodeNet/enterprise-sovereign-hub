# Node.js 22 on Alpine Linux, pinned by digest (the content fingerprint of one
# exact published image), the same base as apps/api/Dockerfile: see the note
# there for where the digest comes from and how to update both together.
FROM node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498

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

# Next.js may write under .next/ while it runs: its cache (.next/cache, for
# example resized images) and fresh copies of any page set to be rebuilt on a
# timer (none today).
# So the app's user owns .next/; the rest stays owned by root. `node` is the
# unprivileged user and group (id 1000) that the base image creates.
RUN chown -R node:node apps/web/.next

WORKDIR /app/apps/web
EXPOSE 3000

# Which commit this image was built from, as a build argument (ARG: a value
# handed to `docker build` with `--build-arg NAME=value`, which exists only
# while the image is built). Used here for the labels below only: the web app
# shows no version anywhere, so unlike apps/api/Dockerfile it is not copied
# into the app's settings with ENV. Traces, which do record it, come from the
# API. Defaults as in apps/api/Dockerfile: "dev" for the commit, empty for the
# build time, when CI or docker-compose.yml does not pass them. Declared after
# the install and build, so a new commit does not rebuild them.
ARG EUNOMIA_RELEASE=dev
ARG EUNOMIA_CREATED=""

# OCI image labels (name=value notes stored in the image under the Open
# Container Initiative's standard names, read by registries and scanners):
# the commit, where the code lives and when the image was built. See
# apps/api/Dockerfile.
LABEL org.opencontainers.image.revision="${EUNOMIA_RELEASE}" \
  org.opencontainers.image.source="https://github.com/IcodeNet/enterprise-sovereign-hub" \
  org.opencontainers.image.created="${EUNOMIA_CREATED}"

# `next build` and `next start` already run as production; this states it for
# anything else started in the container. Set after the install and build so
# pnpm still installs the development packages the build needs.
ENV NODE_ENV=production

# Run as a normal user, not root (USER sets which user the app runs as inside
# the container). 1000:1000 is the user and group id of `node` in the base
# image, written as numbers so a platform that refuses root containers can
# check it (see apps/api/Dockerfile).
USER 1000:1000

# HEALTHCHECK: a command Docker runs inside the container every so often; if
# it fails 3 times in a row the container is marked unhealthy. The web app has
# no health route of its own, so this asks for the chat page, /chat, as
# docker-compose.yml does, with Node's own fetch (no extra package). Timings as
# in apps/api/Dockerfile: failures in the first 30 seconds do not count, a
# check every 30 seconds, 5 seconds each. It reads PORT as `next start` does
# (3000 when unset). It only proves the web app answers: /chat is served
# without asking the API, so whether the API is up is the API's own check.
HEALTHCHECK --start-period=30s --interval=30s --timeout=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/chat').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

# Start Next.js with Node directly, not `pnpm start`. As the container's first
# process, pnpm passes SIGTERM (the platform's "please stop" signal) on but
# exits at once with code 1, and the container ends with it, cutting Next.js
# off. Next.js closes on SIGTERM itself. The design tokens that `pnpm start`
# would rebuild first were already built by the build step above.
CMD ["node", "node_modules/next/dist/bin/next", "start"]
