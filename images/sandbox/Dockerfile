# Kaiju sandbox image (spec D12, KOBE-21): the one image every agent sandbox runs under gVisor.
# Build from the repository root: docker build -f images/sandbox/Dockerfile .
# Every input is pinned (base digests, npm, Pi lockfile, hashed pip lock); bump deliberately.
# No `# syntax=` directive: dockerd's built-in frontend parses this file, so builds don't start
# the external docker/dockerfile frontend container (it crashed intermittently on CI runners:
# "frontend grpc server closed unexpectedly").
# Node 24.23.0, the release services/Dockerfile pins (KOBE-1062), on Debian trixie like the Python base
# the node binary is copied into.
ARG NODE_IMAGE=node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143
ARG PYTHON_IMAGE=python:3.12-slim-trixie@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b
ARG PNPM_VERSION=12.30.1
# 12.2.2 (12.2.3 too) bundles undici 6.29.1 and tar 7.5.22, see .trivyignore.yaml (12.2.1 had 6.29.0: three fixable HIGHs, KOBE-539).
ARG NPM_VERSION=12.2.2
# Init for PID 1 (reaps orphaned tool processes, forwards signals). MIT ("Expat").
ARG TINI_VERSION=0.19.0-3+b8

# kaiju-sandbox-agent, built and deployed with production dependencies only (ships dist/ only).
FROM ${NODE_IMAGE} AS agent
ARG PNPM_VERSION
RUN npm install -g pnpm@${PNPM_VERSION}
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml .pnpmfile.cjs ./
# pnpm patches (patchedDependencies in pnpm-workspace.yaml, KOBE-1115).
COPY patches ./patches
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile \
 && pnpm turbo run build --filter=@kaiju/sandbox-agent... \
 && pnpm --filter=@kaiju/sandbox-agent deploy --prod --legacy /out

# kaiju-runas (KOBE-71): the one privileged file in the image. Starts each Pi process (and so the
# tools it runs) under its own uid; static, so the runtime image needs no compiler.
# Linked statically against musl (MIT, KOBE-375) instead of glibc (LGPL): Debian's musl-gcc, the
# kernel UAPI headers (linux/, asm/; libc-independent) and only musl's start files and libc.a,
# without GCC's crtbegin/crtend or libgcc, so the binary holds Kaiju's code and musl only. A
# missing symbol fails the link rather than pulling in another runtime.
FROM ${PYTHON_IMAGE} AS runas
RUN apt-get update \
 && apt-get install -y --no-install-recommends gcc musl-tools linux-libc-dev \
 && rm -rf /var/lib/apt/lists/*
COPY images/sandbox/runas/kaiju-runas.c /src/kaiju-runas.c
RUN mkdir -p /out /uapi \
 && ln -s /usr/include/linux /usr/include/asm-generic /uapi/ \
 && triplet="$(gcc -dumpmachine)" \
 && ln -s "/usr/include/${triplet}/asm" /uapi/asm \
 && musl="/usr/lib/${triplet%-gnu}-musl" \
 && musl-gcc -std=c11 -O2 -Wall -Wextra -Werror -isystem /uapi -static-pie -fPIE \
      -D_FORTIFY_SOURCE=2 -fstack-protector-strong -Wl,-z,relro,-z,now \
      -nostartfiles -nodefaultlibs -o /out/kaiju-runas \
      "$musl/rcrt1.o" "$musl/crti.o" /src/kaiju-runas.c -lc "$musl/crtn.o"

# Node runtime with a pinned npm, and Pi 1.12.x from its lockfile (spec D13). Dependency install
# scripts are not run (Pi works without them; they would run as root at build time).
FROM ${NODE_IMAGE} AS pi
ARG NPM_VERSION
RUN npm install -g "npm@${NPM_VERSION}" && npm cache clean --force
WORKDIR /opt/pi
COPY images/sandbox/pi/package.json images/sandbox/pi/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force

FROM ${PYTHON_IMAGE}
ARG TINI_VERSION
ENV DEBIAN_FRONTEND=noninteractive \
    NODE_ENV=production \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    MPLCONFIGDIR=/tmp/matplotlib \
    HOME=/home/kaiju

# libpcre2-8-0 is already in the base image; naming it pulls the security fix (KOBE-474).
# `apt-get upgrade` pulls Debian security fixes for the base image's own packages (apt, zlib1g,
# libbrotli1, ...) before the pinned base digest moves, so a fixed CVE does not fail Trivy (KOBE-539).
# KOBE-872: the UTC day of the CI run, so this layer rebuilds daily instead of being reused from
# the layer cache (see services/Dockerfile).
ARG KAIJU_APT_REFRESH=""
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends \
      ca-certificates git curl jq ripgrep unzip zip file less procps libcap2-bin "tini=${TINI_VERSION}" \
      libpcre2-8-0 \
 && rm -rf /var/lib/apt/lists/*

# Fully locked with hashes (`uv pip compile --generate-hashes`, command in requirements.in).
# KOBE-903 licence gate (Chris, 2026-12-06): reportlab's wheel bundles Type 1 fonts and metrics
# with Monotype and Adobe "All Rights Reserved" notices (Helvetica/Arial and Times outlines and
# metrics, Courier, Symbol, ZapfDingbats). They are deleted: PDFs use the standard fonts by name
# without embedding them, and reportlab reads the files only for bitmap rendering (renderPM, not
# installed). Vera, DarkGarden and callig15 stay (approved with KOBE-375).
COPY images/sandbox/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --require-hashes --no-deps -r /tmp/requirements.txt && rm /tmp/requirements.txt \
 && cd "$(python3 -c 'import os, reportlab; print(os.path.dirname(reportlab.__file__))')/fonts" \
 && rm -f _a* _e* co* sy* zd* zx* zy*

COPY --from=pi /usr/local/bin/node /usr/local/bin/node
COPY --from=pi /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
COPY --from=pi /opt/pi /opt/pi
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && ln -s /opt/pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js /usr/local/bin/pi

COPY --from=agent /out/dist /opt/kaiju/sandbox-agent/dist
COPY --from=agent /out/node_modules /opt/kaiju/sandbox-agent/node_modules
COPY --from=agent /out/package.json /opt/kaiju/sandbox-agent/package.json
COPY images/sandbox/entrypoint.sh /opt/kaiju/entrypoint.sh
COPY --from=runas /out/kaiju-runas /opt/kaiju/bin/kaiju-runas
COPY images/sandbox/runas/kaiju-reclaim.sh /opt/kaiju/bin/kaiju-reclaim
# kaiju-policy (KOBE-36): the Pi extension that asks the server about every tool call. Loaded by the
# agent with --extension, last; root-owned and read-only so sandbox code cannot replace it. Only the
# compiled .js files (it imports nothing but node builtins and its own files).
COPY --from=agent /out/dist/kaiju-policy/*.js /opt/kaiju/pi-extensions/kaiju-policy/
# kaiju-models (KOBE-41): the Pi extension that serves the run's model through the Kaiju model
# gateway with the sandbox's session token. Loaded right before kaiju-policy; root-owned and
# read-only; imports node builtins, Pi's own pi-ai and its own files only.
COPY --from=agent /out/dist/kaiju-models/*.js /opt/kaiju/pi-extensions/kaiju-models/
# kaiju-tools (KOBE-128): the Pi extension that registers create_artifact / update_artifact and talks
# to the agent over fd 4. Loaded before kaiju-policy; root-owned and read-only like it; node builtins
# and its own files only. The env var turns it on (and the `artifacts` capability with it).
COPY --from=agent /out/dist/kaiju-tools/*.js /opt/kaiju/pi-extensions/kaiju-tools/
ENV KAIJU_TOOLS_EXTENSION=/opt/kaiju/pi-extensions/kaiju-tools/index.js
# kaiju-exec (KOBE-167): the Pi extension that replaces Pi's seven built-in tools with ones that run
# in an executor process under the Pi identity's partner uid (the agent's dist/exec/executor, read
# by those uids), over fd 5. Loaded right before kaiju-policy; root-owned and read-only like it;
# node builtins, Pi's own package and its own files only. KAIJU_TOOL_EXECUTOR (the pod spec, from
# the chart's sandbox.toolExecutor.enabled) switches the routing on or off per install.
COPY --from=agent /out/dist/kaiju-exec/*.js /opt/kaiju/pi-extensions/kaiju-exec/
ENV KAIJU_EXEC_EXTENSION=/opt/kaiju/pi-extensions/kaiju-exec/index.js
# kaiju-codemode (KOBE-1076): Pi's codemode without its model helpers, loaded only for agents that
# have it on. Loaded before kaiju-policy; root-owned and read-only like it; Pi's own package and its
# own files only. The env var names it (and the agent then announces the `codemode` capability).
COPY --from=agent /out/dist/kaiju-codemode/*.js /opt/kaiju/pi-extensions/kaiju-codemode/
ENV KAIJU_CODEMODE_EXTENSION=/opt/kaiju/pi-extensions/kaiju-codemode/index.js
# Egress for Pi's tools (KOBE-39): the BASH_ENV script that turns the agent's rotating egress
# token file into HTTPS_PROXY for each bash tool call. Root-owned and read-only: it runs in every
# tool's shell, so sandbox code must not be able to change it.
COPY images/sandbox/egress-env.sh /opt/kaiju/egress-env.sh
# Notebooks (KOBE-464, docs/specs/notebooks.md NB10): the bridge the agent starts per thread kernel,
# under the kernel's own uid, over stdio. Root-owned and read-only like the extensions; it starts
# ipykernel with the ZeroMQ ipc transport (unix sockets in a private directory, no TCP port).
COPY images/sandbox/kernel/kaiju-kernel-bridge.py /opt/kaiju/kernel/kaiju-kernel-bridge.py
ENV KAIJU_KERNEL_BRIDGE=/opt/kaiju/kernel/kaiju-kernel-bridge.py
# The former built-in gallery skills (KOBE-88) are Kaiju-published catalog skills (KOBE-317): the
# server ships them (services/server/builtin-skills) and each run fetches them as skill bundles,
# so the image carries none. Their helper scripts run on the Python stack above.

# Users (KOBE-71): `kaiju` (1000) runs kaiju-sandbox-agent; group `kaiju` (1000) is also the shared
# /workspace group (the pod's fsGroup). `kaiju-agent` (1001) is a group only the agent has (pod
# supplementalGroups): it alone may execute kaiju-runas. `kaiju-pi-<n>` (2000+n, own group each) are
# the Pi identities: each Pi process and its tools run as one of them (the pod gives the agent
# their groups too, so it can hand a Pi its private runtime directory). `kaiju-tool-<n>` (3000+n,
# own group each) are their partner (tool) uids (KOBE-166, docs/design/paired-tool-uid.md): n pairs
# with `kaiju-pi-<n>`, shares the workspace group 1000 only, and is in no group of the Pi's.
# /workspace is the persistent volume, /opt/kaiju/pi-extensions the root-owned Pi extensions, /run/kaiju-agent the
# agent-only directory the pod mounts the bootstrap token under, /run/kaiju-pi the mount point of
# the volume the agent creates each Pi's private runtime directory in (KOBE-41/71).
# Setuid/setgid bits are stripped so sandbox code has no privilege-escalation helpers; the only
# privileged file is kaiju-runas (file capabilities setuid+setgid, executable by `kaiju-agent` only).
# KOBE-830: the users were `kobe`, `kobe-agent`, `kobe-pi-<n>` and `kobe-tool-<n>` until the rename,
# with these same numeric ids (volumes own files by number, so nothing is chowned). `/home/kobe` is
# a root-owned symlink to `/home/kaiju` in /home (root, 0755) on the read-only root filesystem, so
# paths that older sessions, virtualenvs and tool configs stored keep resolving; no sandbox uid can
# repoint or remove it, and it leads only to the home the agent and its tools already share.
RUN groupadd --gid 1000 kaiju \
 && useradd --uid 1000 --gid 1000 --create-home --home-dir /home/kaiju --shell /bin/bash kaiju \
 && ln -s /home/kaiju /home/kobe && chown -h 0:0 /home/kobe && chmod 0755 /home \
 && groupadd --gid 1001 kaiju-agent \
 && for n in $(seq 0 63); do \
      groupadd --gid $((2000 + n)) "kaiju-pi-$n" \
      && useradd --uid $((2000 + n)) --gid $((2000 + n)) --no-create-home --home-dir /home/kaiju \
           --shell /bin/bash "kaiju-pi-$n" || exit 1; \
    done \
 && for n in $(seq 0 63); do \
      groupadd --gid $((3000 + n)) "kaiju-tool-$n" \
      && useradd --uid $((3000 + n)) --gid $((3000 + n)) --no-create-home --home-dir /home/kaiju \
           --shell /bin/bash "kaiju-tool-$n" || exit 1; \
    done \
 && git config --system --add safe.directory /workspace \
 && git config --system --add safe.directory '/workspace/*' \
 && mkdir -p /workspace /run/kaiju-agent /run/kaiju-pi \
 && chown 1000:1001 /run/kaiju-agent && chmod 0700 /run/kaiju-agent \
 && chmod 0555 /opt/kaiju/entrypoint.sh \
 && chown 0:0 /opt/kaiju/egress-env.sh && chmod 0444 /opt/kaiju/egress-env.sh \
 && chown -R 0:0 /opt/kaiju/kernel && chmod 0444 /opt/kaiju/kernel/kaiju-kernel-bridge.py \
 && chmod 0555 /opt/kaiju/kernel \
 && chown -R 0:0 /opt/kaiju/pi-extensions \
 && chmod 0444 /opt/kaiju/pi-extensions/kaiju-policy/*.js /opt/kaiju/pi-extensions/kaiju-models/*.js /opt/kaiju/pi-extensions/kaiju-tools/*.js /opt/kaiju/pi-extensions/kaiju-exec/*.js /opt/kaiju/pi-extensions/kaiju-codemode/*.js \
 && chmod 0555 /opt/kaiju/pi-extensions /opt/kaiju/pi-extensions/kaiju-policy /opt/kaiju/pi-extensions/kaiju-models /opt/kaiju/pi-extensions/kaiju-tools /opt/kaiju/pi-extensions/kaiju-exec /opt/kaiju/pi-extensions/kaiju-codemode \
 && chown kaiju:kaiju /workspace \
 && find / -xdev -perm /6000 -type f -exec chmod a-s {} + \
 && chown 0:1001 /opt/kaiju/bin/kaiju-runas && chmod 0750 /opt/kaiju/bin/kaiju-runas \
 && chown 0:0 /opt/kaiju/bin/kaiju-reclaim && chmod 0555 /opt/kaiju/bin/kaiju-reclaim \
 && chmod 0755 /opt/kaiju/bin \
 && setcap cap_setuid,cap_setgid=ep /opt/kaiju/bin/kaiju-runas \
 && chmod 0644 /etc/passwd /etc/group && chmod 0640 /etc/shadow

# Kaiju's license, NOTICE and third-party inventory (Apache-2.0 section 4, KOBE-375).
COPY LICENSE NOTICE THIRD_PARTY_LICENSES.md /usr/share/doc/kaiju/
USER 1000:1000
WORKDIR /workspace
# tini is PID 1; the entrypoint disables core dumps and runs node with --disable-sigusr1. Pod specs
# must set `args` only, never `command` (that would bypass all three).
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/kaiju/entrypoint.sh"]
