#!/usr/bin/env bash
# Installs the kubernetes-sigs/agent-sandbox controller with extensions (claims, templates, warm
# pools). Pinned; moved from v1.0.4 by KOBE-1073 (findings in docs/ledger/KOBE-1073.md).
set -euo pipefail
# Bump both together; the checksum guards against a moved or tampered release asset.
VERSION="v1.0.15"
SHA256="96f2fdcbb84597aebf74dfeff190cb14e1c73ac249f52f01e13d64e99c7ca360"
KUBECTL="${KUBECTL:-kubectl}"
URL="https://github.com/kubernetes-sigs/agent-sandbox/releases/download/${VERSION}/sandbox-with-extensions.yaml"

manifest=$(mktemp)
trap 'rm -f "$manifest"' EXIT
echo "==> installing agent-sandbox ${VERSION}"
curl -fsSL --retry 5 --retry-all-errors --retry-delay 3 --connect-timeout 20 -o "$manifest" "$URL"
actual=$( (sha256sum "$manifest" 2>/dev/null || shasum -a 256 "$manifest") | cut -d' ' -f1)
[[ "$actual" == "$SHA256" ]] || { echo "checksum mismatch for $URL: $actual" >&2; exit 1; }
$KUBECTL apply --server-side -f "$manifest"
$KUBECTL -n agent-sandbox-system rollout status deploy/agent-sandbox-controller --timeout=180s
$KUBECTL api-resources --api-group=agents.x-k8s.io
