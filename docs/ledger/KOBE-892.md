# KOBE-892: Model and provider logos: bundled icons with Site console overrides, shown in the model picker

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-892-model-logos` in `../Kaiju-wt892`
- **Depends on:** none

## Plan

1. Bundled icons + matcher (`packages/protocol/src/model-logos.ts`), SVGs in
   `apps/web/public/model-logos/`.
2. Overrides: table `model_logos` (migration 0274), routes, audit `models.logo.changed`.
3. Logos in `GET /v1/site/models` and `GET|PUT /v1/team/models`.
4. Composer picker: native select → Radix Select listbox with logos.
5. Site console logo editor; Team console logo beside each name.
6. Licensing inventory, licensing.md trademark note, guide pages.

## Decisions

- **Icon set:** LobeHub `@lobehub/icons-static-svg` 1.107.0, MIT (repo LICENSE checked; the npm
  package declares MIT and ships only the SVGs). 45 SVGs vendored unmodified with the MIT text and
  a trademark note in `apps/web/public/model-logos/LICENSE`. Coloured variant where it has no
  `currentColor`, else the one-colour variant, drawn by the web as a CSS mask in the text colour
  (visible in both themes). A test pins one file per bundled id.
- **Matching order** (pure, tested): model override → model family from the provider's model id,
  then the alias → the provider's logo (override, or kind; for `openai_compatible` hints in id,
  name and base URL, e.g. `:11434` → Ollama) → default (lucide box). A provider override sits
  below a family match, so qwen on a custom endpoint still shows Qwen; a per-model override wins.
- **Storage:** one site table `model_logos` (no team_id, no RLS, like `site_branding_assets` and
  the catalog; ALL privileges): exactly one of `provider_id`/`alias` (FKs, ON DELETE CASCADE, so
  a removed provider or model takes its logo), either `bundled` or the file (bytea, PNG/SVG,
  ≤ 256 KiB, ≤ 512 px, sha256) — DB checks are the backstop for the server's checks. A bundled id a
  later release drops counts as automatic.
- **SVG safety:** the site logo's rule (`branding/svg.ts`): an unsafe SVG is **refused with the
  reason**, never cleaned and stored (the repo's TH8 decision; "sanitised" in the ticket is met by
  refusal). Served with the site logo's headers (`nosniff`, CSP `default-src 'none'; …; sandbox`)
  and only ever shown through `<img>`. Upload route served to any signed-in user (the picker),
  `Cache-Control: private, … immutable` with `?v=<sha256>`, else `no-cache` + ETag.
- **Routes:** `PUT /v1/site/models/logos/{target}/{id}` (`{"icon"}`),
  `PUT …/{target}/{id}/file` (multipart, Content-Length checked before reading),
  `DELETE …/{target}/{id}` (reset), all `site.models.manage`; `GET /v1/model-logos/{target}/{id}`
  (session). Same icon/file again or a reset without override: no write, no audit event.
- **Picker:** Radix Select (already a dependency via `radix-ui`): trigger keeps role combobox and
  the name "Model for this conversation" (aria-label; its text is the chosen model), listbox
  portalled into the chat root, `position="popper"`. Follow-default (`""`) maps to a sentinel item
  value inside the listbox only. `data-value` on the trigger and items (tests, e2e). Unit tests
  moved from `selectOptions` to `chooseModel`/`modelValue`/`modelOptionNames`
  (`components/chat/testing.tsx`).
- One PR with the migration (the coordinator asked for one PR); split if preferred.

## Open questions (for Chris or the coordinator)

- Session info still names the model without its logo (ticket said "if cheap"; left out).
- gate1 browser check: `e2e/browser/tests/model-logos.spec.ts` (new) plus the updated
  `thinking.spec.ts` and `gate5/u22-fork-compare.spec.ts` need a run after deploy.

## Evidence (acceptance criteria → test or command output)

- ac-1: `packages/protocol/src/model-logos.test.ts` (families, providers, resolution);
  `services/server/src/models/model-logos.db.test.ts` "automatic logos" (the gate1 shape:
  Anthropic, Ollama Cloud, Mac mini on :11434, an unknown endpoint → default).
- ac-2: same DB test, "overrides" (choose, provider override reaching models, upload, reset,
  audit events, persistence, site admins only); `apps/web/components/admin/site/model-logos.test.tsx`.
- ac-3: `services/server/src/models/logo-image.test.ts` (every refused SVG fixture, script, event
  handler, external refs, wrong types, size); DB test "uploads are checked and served safely"
  (headers, 401 without session); `packages/db/src/model-logos.db.test.ts` (DB backstops).
- ac-4: `apps/web/components/chat/model-picker.test.tsx` "model logos and the listbox's keyboard"
  (logo decorative, arrows/Enter/Escape/type-ahead, focus return, disabled, follow default), and
  every existing picker test; e2e spec above for gate1.
- ac-5: `tools/license-check/inventory.yaml` row `lobehub-icons`, `pnpm licenses:update`,
  `pnpm license:check` green; guide `models.md`, `admin/site-admin.md`, `whats-new.md`.
