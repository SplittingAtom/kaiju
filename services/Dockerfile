# One image definition for the Node services server, mcp-proxy, egress-proxy and model-gateway
# (KOBE-723): the base image, its hardening and the runtime user are edited here once. Build from
# the repository root and name the service (its directory under services/):
#   docker build -f services/Dockerfile --build-arg SERVICE=server .
# No `# syntax=` directive: dockerd's built-in frontend parses this file, so builds don't start
# the external docker/dockerfile frontend container (it crashed intermittently on CI runners:
# "frontend grpc server closed unexpectedly").
# Digest-pinned: Node 24.23.0 (refreshed 2026-12-04, KOBE-872); since 24.22.1 its root store lacks emSign ECC Root CA - G3 (KOBE-486).
ARG NODE_IMAGE=node:24-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
ARG PNPM_VERSION=12.30.1

FROM ${NODE_IMAGE} AS build
ARG PNPM_VERSION
RUN npm install -g pnpm@${PNPM_VERSION}
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml .pnpmfile.cjs ./
# pnpm patches (patchedDependencies in pnpm-workspace.yaml, KOBE-1115).
COPY patches ./patches
RUN pnpm fetch
COPY . .
# Declared after the shared layers above, so the four services reuse them from the build cache.
ARG SERVICE
RUN case "${SERVICE}" in \
      server|mcp-proxy|egress-proxy|model-gateway) ;; \
      *) echo "error: --build-arg SERVICE must be server, mcp-proxy, egress-proxy or model-gateway (got '${SERVICE}')" >&2; exit 1 ;; \
    esac \
 && pnpm install --offline --frozen-lockfile \
 && pnpm turbo run build --filter=@kaiju/${SERVICE}... \
 && pnpm --filter=@kaiju/${SERVICE} deploy --prod --legacy /out

FROM ${NODE_IMAGE}
ENV NODE_ENV=production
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
COPY --from=build /out ./
# Kaiju's license, NOTICE and third-party inventory (Apache-2.0 section 4, KOBE-375).
COPY LICENSE NOTICE THIRD_PARTY_LICENSES.md /usr/share/doc/kaiju/
# KOBE-837: the build the image reports, as in apps/web/Dockerfile (the commit, its ISO 8601 date,
# an optional release version), for a later Site console or API view; nothing reads it yet.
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
CMD ["node", "dist/index.js"]
