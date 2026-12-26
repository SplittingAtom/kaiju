# Build from the repository root: docker build -f apps/web/Dockerfile .
# No `# syntax=` directive: dockerd's built-in frontend parses this file, so builds don't start
# the external docker/dockerfile frontend container (it crashed intermittently on CI runners:
# "frontend grpc server closed unexpectedly").
# Digest-pinned: Node 24.23.0 (refreshed 2026-12-04, KOBE-872); since 24.22.1 its root store lacks emSign ECC Root CA - G3 (KOBE-486).
ARG NODE_IMAGE=node:24-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
ARG PNPM_VERSION=12.30.1

FROM ${NODE_IMAGE} AS build
ARG PNPM_VERSION
RUN npm install -g pnpm@${PNPM_VERSION}
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml .pnpmfile.cjs ./
# pnpm patches (patchedDependencies in pnpm-workspace.yaml, KOBE-1115).
COPY patches ./patches
RUN pnpm fetch
COPY . .
# KOBE-487: the build id open tabs compare with /api/build (e.g. local-<sha12>); empty = a fresh
# random one per build. Declared after COPY so it never invalidates the dependency layers.
ARG KAIJU_BUILD_ID=""
ENV KAIJU_BUILD_ID=${KAIJU_BUILD_ID}
RUN pnpm install --offline --frozen-lockfile \
 && pnpm turbo run build --filter=@kaiju/web...

FROM ${NODE_IMAGE}
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=8080 HOSTNAME=0.0.0.0
# Debian security fixes for the base image's own packages (apt, ...) before the pinned digest moves,
# so a fixed CVE does not fail publish's Trivy gate; npm, npx and corepack go too: the app runs with
# node only, and the bundled npm carried fixable HIGHs (undici, brace-expansion) (KOBE-539).
# KOBE-872: the UTC day of the CI run (scripts/apt-refresh-date.sh). This RUN's text and the base
# digest never change, so without it BuildKit reused the cached upgrade layer from before Debian's
# fixes shipped and the Trivy gate failed on fixed CVEs; a new day rebuilds this layer and the ones
# after it, while the build stage stays cached. Any value works locally; empty is fine too.
ARG KAIJU_APT_REFRESH=""
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
WORKDIR /app
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build /repo/apps/web/public ./apps/web/public
# Next.js needs a writable cache dir; everything else stays root-owned
RUN mkdir -p apps/web/.next/cache && chown 1000:1000 apps/web/.next/cache
# Kaiju's license, NOTICE and third-party inventory (Apache-2.0 section 4, KOBE-375).
COPY LICENSE NOTICE THIRD_PARTY_LICENSES.md /usr/share/doc/kaiju/
# The shipped fonts' licenses (SIL OFL 1.1, KOBE-555); the browser gets the fonts from .next/static.
COPY apps/web/app/fonts/outfit/OFL.txt /usr/share/doc/kaiju/fonts/outfit/OFL.txt
COPY apps/web/app/fonts/jetbrains-mono/OFL.txt /usr/share/doc/kaiju/fonts/jetbrains-mono/OFL.txt
# KOBE-837: the build the running app reports (the guide shows it beside its title): the commit
# (hex), its date (ISO 8601, e.g. `git log -1 --format=%cI`) and an optional release version, e.g.
#   --build-arg KAIJU_BUILD_SHA=$(git rev-parse HEAD) --build-arg KAIJU_BUILD_DATE=$(git log -1 --format=%cI)
# Read at runtime from ENV, never inlined into the bundle; empty or malformed = "Development build".
# Declared last so a new commit only rebuilds this layer.
ARG KAIJU_BUILD_SHA=""
ARG KAIJU_BUILD_DATE=""
ARG KAIJU_BUILD_VERSION=""
# KOBE-1000 (WN-4): the build's name, MMDDYY-n (e.g. 121226-0), from the deploy script; optional.
ARG KAIJU_BUILD_NUMBER=""
ENV KAIJU_BUILD_SHA=${KAIJU_BUILD_SHA} KAIJU_BUILD_DATE=${KAIJU_BUILD_DATE} KAIJU_BUILD_VERSION=${KAIJU_BUILD_VERSION} KAIJU_BUILD_NUMBER=${KAIJU_BUILD_NUMBER}
# Files stay root-owned (read-only to the app); numeric non-root user so runAsNonRoot can verify it.
USER 1000:1000
EXPOSE 8080
CMD ["node", "apps/web/server.js"]
