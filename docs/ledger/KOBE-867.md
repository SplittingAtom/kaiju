# KOBE-867: Dependabot wave 2026-11-30, seven patch and minor bumps in one branch

- **Status:** merged (PR #775); earlier: in review (not pushed; the coordinator lands it)
- **Branch / worktree:** `group-171-deps-wave` in `../Kobe-g171`
- **Depends on:** none. Majors are KOBE-856..861, Pi is KOBE-855, jose and assistant-ui are KOBE-822.
- **Closing the PRs:** after merge, close #749, #715, #714, #713, #712, #710 and #709 (ac-3).

## Applied

| PR   | Package                              | From → to        | Notes                                                                                                                                                                                                                                                                                                 |
| ---- | ------------------------------------ | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #749 | reportlab (sandbox image)            | 5.1.0 → 5.1.1    | `requirements.in`, and the reportlab entry of `requirements.txt` only (both release hashes, checked against PyPI). Dependabot's lock also added `debugpy`, which the lock leaves out on purpose (`--unsafe-package debugpy`, KOBE-464): not taken. 5.1.1 needs pillow >= 13.0.0; the lock has 13.0.0. |
| #715 | lucide-react                         | 1.70.0 → 1.77.0  | Range `^1.77.0`; the lock is held at 1.77.0 (a fresh resolve picked 1.83.0, which the PR did not ask for).                                                                                                                                                                                            |
| #714 | @tailwindcss/postcss                 | 4.3.3 → 4.3.5    | Now matches tailwindcss 4.3.5 (KOBE-821); the duplicate tailwindcss 4.3.3 and lightningcss 1.32.0 drop out of the lock.                                                                                                                                                                               |
| #713 | @modelcontextprotocol/ext-apps (dev) | 2.0.3 → 2.0.4    |                                                                                                                                                                                                                                                                                                       |
| #712 | @hono/node-server                    | 2.1.6 → 2.1.11   | Range `^2.1.11` in `services/server` and `services/mcp-proxy`.                                                                                                                                                                                                                                        |
| #710 | @testing-library/user-event (dev)    | 14.6.8 → 14.6.13 |                                                                                                                                                                                                                                                                                                       |
| #709 | Bifrost (`maximhq/bifrost`)          | v2.5.1 → v2.6.0  | Dependabot changed only the Dockerfile; the chart (`values.yaml`, `_models.tpl` defaults) and `charts/kaiju/tests/models.test.ts` pin the same tag and digest and moved with it. Digest `sha256:5968d007…22e3` confirmed with Docker Hub's registry API.                                              |

The lock was regenerated with `pnpm install` on current main (no stale lockfile taken). jose stays 6.2.12 (KOBE-822
untouched); the `undici` override is unchanged.

## Bifrost v2.6.0 (ac-2)

Read the `transports/v2.6.0` release notes against Kaiju's use: `services/server/src/models/bifrost-admin.ts`
(providers, keys, governance customers/teams/virtual keys, model list and refresh), the chart's `config.json`
(`kaiju.bifrostConfig`) and the model gateway's path allowlist (`services/model-gateway/src/routes.ts`).

- **No breaking change for Kaiju.** Breaking items are the Go SDK ElevenLabs speech alignment field rename, the
  reserved `/gateway` base path (Kaiju sets no `server.base_path`), `BIFROST_PLUGIN_URL_ALLOWLIST` for URL plugins
  (Kaiju loads none) and `sarvam-30b` removal. None are used.
- **New: a virtual key naming the same provider twice is refused with 400.** Kaiju builds `provider_configs` from an
  object's entries, one per provider, so it is not affected.
- **Fixes that help Kaiju:** saving a team or customer no longer rewrites its teams or virtual keys (the sync PUTs
  teams with `customer_id`); updating a team's or customer's rate-limit maximum alone no longer 500s; deterministic
  provider config hashes (API-added keys were sometimes dropped on restart); Anthropic streaming cached tokens no
  longer counted twice; an active-requests gauge leak on early cancels; Go 1.27.4 and dependency CVE fixes.
- **New routes** (`POST /v1/mcp` serving Bifrost's own API as MCP tools, `/gateway/claude-code`, `/elevenlabs`,
  realtime WebSockets): unreachable from sandboxes, since the model gateway forwards only the allowlisted inference
  paths; the MCP route runs Bifrost's admin auth, which stays behind the admin password.
- **Store migrations:** additive tables, nullable columns and indexes on `config.db`, none rewrite rows, several
  one-way (model routers, datasheet overrides). Log-store migrations do not apply (`logs_store.enabled: false`).
  Upgrade note in `docs/install.md`: back up the Bifrost PVC first, as for v2.5.1.
- **Metric:** `bifrost_upstream_latency_seconds` no longer includes queue wait. Kaiju's dashboards do not read it.
- **Licence:** re-checked at `transports/v2.6.0`: root `LICENSE` (Apache-2.0) and `THIRD_PARTY_NOTICES.md` are
  byte-identical to v2.5.1 (same git blob). Inventory row, `THIRD_PARTY_LICENSES.md` and `docs/licensing.md` updated.

## Licences

`pnpm licenses:update` refreshed `THIRD_PARTY_LICENSES.md` (NOTICE unchanged). `images/sandbox/third-party-licenses.json`
edited by hand for reportlab 5.1.1 (same package set, same licence class). reportlab's bundled fonts are byte-identical
between 5.1.0 and 5.1.1, so nothing new ships. `pnpm license:check` passes.

## Open questions (for Chris or the coordinator)

- Not caused by this ticket, noticed while checking fonts: the approved `reportlab-fonts` inventory row (KOBE-375) says
  `reportlab 5.0.1`. The earlier 5.0.1 → 5.1.0 bump added 16 `.afm` metric files (FontForge-generated) next to the
  already-shipped Type 1 substitutes (`_a______.pfb` and friends); their headers carry a Monotype "All Rights Reserved"
  notice, as the `.pfb` files already did. Worth a look at the next gate review; the row was left as is.

## Evidence (acceptance criteria → test or command output)

- **ac-1:** see Verification below. The sandbox image test cannot run here (no Docker engine): CI's
  `sandbox-image.yml` (build, `images/sandbox/test-image.sh`, Trivy) must pass on the PR.
- **ac-2:** changelog review above. The e2e model gateway steps (k3d e2e, Bifrost v2.6.0 from the chart) must pass in
  CI; no image could be pulled locally.
- **ac-3:** after merge (coordinator).

## Verification

Local (no Docker engine): `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm license:check`,
`node scripts/rename/guard.mjs`, `node scripts/check-site-wording.mjs` and `scripts/check-public-hygiene.sh` pass.
`pnpm test`: web 4561/4561, server 4843 passed (10 skipped), mcp-proxy 175/175, model-gateway 272/272, chart 454/454,
sandbox-agent 1321 passed (201 skipped), egress-proxy 182/182, db 1151/1151, protocol, cli, telemetry and the other
packages green. One egress-proxy test (`real-git.test.ts`, large clone, "curl 52 Empty reply") failed once under the
full parallel run and passed alone and in a second run; egress-proxy has no bumped dependency. `test:db` suites were
not run (no DB-touching change).

CI must cover: `sandbox-image.yml` (reportlab 5.1.1 image build, `test-image.sh`, Trivy) and the k3d e2e model gateway
steps against Bifrost v2.6.0.

## User guide

No change: the npm bumps are patch or minor with no change to anything a member, admin or in-sandbox agent sees or can
do; reportlab moves one patch release and the guide names no version of it; Bifrost is operator-side (install notes
updated in `docs/install.md`), and agents reach it only through the unchanged model gateway paths.
