# KOBE-896: Smart Starters SS-D: admin and member controls, guide

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-896-smart-starters-controls` in `../Kaiju-wt896`
- **Depends on:** KOBE-893 (settings, tables), KOBE-894 (refresh), KOBE-895 (chips), all merged.

## Plan

Server curation routes the earlier phases did not add; Site console setting; Team console page;
member opt-out page; guide page, links and whats-new.

## Decisions

- **New routes** (`routes/smart-starters.ts`, logic in `smart-starters/curation.ts`), all Workspace
  admins (`team.models.manage`, as the switch), zod (strict), `withTeam()`, OpenAPI catalog
  entries, route inventory snapshot:
  - `GET /v1/team/smart-starters/preview`: settings, last refresh, every starter (hidden
    included, with member counts), resources named by project / connector name and path / tool
    (not viewer-filtered: the admin's console list; the chips stay filtered).
  - `POST /v1/team/smart-starters/refresh`: `deps.smartStarters.refresh(team, { trigger:
"on_demand", requestedBy })`; counts on success; failures `refresh_<reason>`: 409 (inactive,
    no carrier, no model, budget), 429 (busy: the existing 5-minute lease is the rate limit,
    SSD1), 502 (call failed, unreadable reply), 503 (server calls not configured).
  - `POST /v1/team/smart-starters/starters` `{ label (1-80), prompt? (1-500, default label) }`:
    an `admin` row (pinned, `created_by`), at most **4** per Workspace (only 4 chips are shown),
    serialised on the `teams` row lock; 409 `too_many`.
  - `PUT /v1/team/smart-starters/starters/:id/hidden` `{ hidden }`: generated rows only (409
    `not_generated` for an admin row, which the table's check forbids hiding).
  - `DELETE /v1/team/smart-starters/starters/:id`: admin rows only (409 `not_admin`; generated
    suggestions are hidden, never deleted, so the job does not bring them back).
  - Non-uuid ids answer 404. Another Workspace's id answers 404 (RLS + team filter).
- **Audit:** one new event `team.smart_starter_curated` (`starterId`, `change` hidden / unhidden /
  created / deleted), id only, never wording; doc row in `models.doc.ts`, table regenerated.
- **Last refresh** (`smart-starters/last-refresh.ts`): the refresh wrapper now stores the outcome
  of every refresh that ran (not `busy` / `inactive`) in `teams.settings.smart_starters_last_refresh`
  (trigger, start, finish, ok, reason or counts; no wording, no error detail). A failure to store it
  only logs. No migration (jsonb settings, like `smart_starters_run_at`).
- **Team console › Smart Starters** (`/admin/team/smart-starters`, group Workspace settings, after
  Follow-ups): switch with the privacy hint (titles sent to the model provider, spec §4 rule 7),
  disabled with a notice while the Site does not allow it (an admin can still turn it off);
  Refresh section (Refreshing…, last refreshed / why the last one wrote nothing, outcome notice);
  Your pinned starters (list + Delete with confirm, Chip text / Message box text, Pin starter);
  Suggestions table (Members, Shown / Pinned / Hidden, Hide / Show); Popular resources table.
  Guide link in the page header.
- **Site console › Settings › Smart Starters**: `Allow Smart Starters` form
  (`smart-starters-site-form.tsx`), shown when the server reports the field.
- **Member opt-out:** there was no member settings page (the profile menu had a slot for one), so
  a new **My settings** page (`/me/settings`, profile menu, panel `my-settings`) holds **Use my
  conversations for Smart Starters** (checked = counted), saying it applies from the next refresh
  and whether the Workspace has the feature on.
- **Usage page:** the web's kind labels were missing the newer server-call kinds; added Skill
  manifests, Memory learning, Memory embeddings and Smart Starters. The by-member breakdown still
  lists the spend under the carrier admin (KOBE-906); the guide says so.

## Guide (docs/guide)

- New page `docs/guide/chat/smart-starters.md` (member sections, then "For workspace admins":
  who turns them on, refresh, preview / hide / pin, cost incl. KOBE-906 note). Privacy rules in
  plain words, including that refreshes send a few conversation titles verbatim to the
  Workspace's model provider (KOBE-894 must).
- Linked from `chat/composer.md` (suggestions section), `getting-started.md` (first
  conversation), `admin/team-admin.md` (Workspace settings table row), `admin/site-admin.md`
  (Settings). Console pages link to it (Team page header, Site form, My settings).
- `whats-new.md`: new top section + summary clause.
- **For agents: no change.** In-sandbox agents never see or call Smart Starters: chips are a web
  screen before the first message, the curation routes need a Workspace admin's session, and no
  agent tool or docs tool depends on them.

## Open questions (for Chris or the coordinator)

- Admin starter cap of 4 (SSD4 shows at most 4 chips) is my choice.
- Pinning a generated suggestion (the table's `pinned` on generated rows) has no UI or route; the
  brief asked for pinning the admin's own wording only.
- KOBE-906 (Usage page by-member breakdown) remains open.

## Evidence (acceptance criteria → test or command output)

- ac-1: `services/server/src/routes/smart-starters-curation.db.test.ts` (admins only, preview,
  hide / unhide audited once per change and Workspace-scoped, admin starters up to 4 / refused
  hide / delete, Refresh now 409 off, 200, 429 busy, last refresh recorded);
  `services/server/src/smart-starters/last-refresh.test.ts`;
  `apps/web/components/admin/team-smart-starters-page.test.tsx` (switch, disabled while the Site
  forbids, refresh outcome and failure, hide, pin, delete);
  `apps/web/components/admin/site-pages.test.tsx` "Settings: Smart Starters".
- ac-2: `apps/web/components/me/my-settings.test.tsx`; opt-out counting itself is SS-B's
  `refresh.db.test.ts` (opted-out excluded) and SS-A's route test.
- ac-3: guide page + whats-new above; `@kaiju/guide` tests.
