# KOBE-1079 final gate decisions (2026-12-27)

release-note: none (contributor/operator docs and licence records only)

- Licence approvals recorded (inventory, sandbox image exceptions including pypdfium2,
  THIRD_PARTY_LICENSES.md); `pnpm license:gate` passes.
- Pi 1.10 marked user-approved 2026-12-27 in CLAUDE.md.
- User-tables exception names both tables (`member_connector_credentials`, `agent_suggestion_state`).
- Dev and CI use k3d (k3s in Docker); Tilt drives the dev loop (CLAUDE.md, RUN-LEDGER).
- Models reach sandboxes via model-gateway, then Bifrost (CLAUDE.md).
- Ticket agents use Opus 5.5, Sonnet for mechanical fixes (`docs/agent-prompt.md`).
- Minimum CloudNativePG operator 1.31.0, older untested (`docs/install.md`; no runtime check).
- `docs/rate-limits.md`: dropped `:line` suffixes from file references.
