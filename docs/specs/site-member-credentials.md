# Site-level member credentials for MCP connectors

> **Build status (KOBE-1051 review, 2026-12-26): Implemented.**
>
> - **Built by:** KOBE-934, PRs #889, #891.
> - **Diverged from this spec:** none recorded in the ledgers.
> - **Decisions changed later:** Chris 2026-12-09: promoting an OAuth grant moves it (the old Workspace grant stops working); the user-tables exception is in CLAUDE.md (KOBE-934).
> - **Open:** none.
>
> This block is the review record; the text below is the spec as agreed and is not rewritten.

Status: **approved** (Chris, 2026-12-09). Origin: KOBE-934 (requested 2026-12-07). The seven
decisions in §2 are the owner's and binding; §3 onwards is the design that implements them.

## 1. Problem

A connector whose `credential_source` is `member` needs each member's own API key or OAuth sign-in.
Today that credential is stored per Workspace: `connector_grants` is a team table keyed
`(team_id, user_id, connector_id)`, sealed with the KOBE-107 envelope bound to the team
(KOBE-108/109). A member in N Workspaces enters the same key, or signs in to the same server, N
times. The admin's site-wide key (`connector_site_keys`, KOBE-303) is a different feature (one key
for everybody, connectors in `site` mode) and stays as it is.

Goal: a member sets their credential for a connector once, in My area → Connectors, and it is used
in every Workspace that enables the connector for them, unless that Workspace has its own
credential for them or forbids Site credentials.

## 2. Decisions (Chris, 2026-12-09)

1. **Storage.** A new user-scoped Site table keyed `(user_id, connector_id)`, RLS `ENABLE` +
   `FORCE` with a policy on the current user, set transaction-locally
   (`set_config(..., true)`) by one helper, `withUser()`, the way `withTeam()` sets the team.
   Never readable by another member, a Workspace admin or a Site admin. Sealed with AAD bound to
   user + connector. This is a new documented exception to the every-team-table rule (CLAUDE.md
   non-negotiables, "KOBE-934, user-approved 2026-12-09"); a guard test makes `withUser()` the only
   setter of the user setting, and probe tests prove another user or an admin cannot read or use a
   row.
2. **Precedence.** Workspace credential > member's Site credential > admin site key. No
   per-Workspace picker.
3. **Workspace control.** A Workspace-admin switch per connector, "Members may use their Site
   credential", default on. Off: a run says a Workspace credential is needed; no silent fallback to
   the Site credential.
4. **Lifecycle.** Deleted on account deactivation or deletion, or by the member. Leaving
   Workspaces does not delete it.
5. **OAuth.** One token per member + connector, refreshed under the KOBE-778 lease whichever
   Workspace's run needs it. A revocation affects every Workspace; the member signs in again once.
6. **Audit.** Set, replace and delete go to the Site audit log (never the secret). Each use is
   recorded in the using Workspace's audit log with the credential source.
7. **Migration.** Nothing moves silently. My area → Connectors offers "Use this for all
   Workspaces" next to an existing Workspace credential: it copies the credential to Site level
   (re-sealed) and asks whether to remove the Workspace copy.

Secrets never enter sandboxes: the MCP proxy attaches the credential server-side, as today.

### 2.1 Admin site key and the switch (decided here, consistent with today)

A connector is either in `member` mode (members' own credentials) or in `site` mode (one admin key,
KOBE-303); the modes never mix today: a `site` connector ignores members' grants and a `member`
connector never falls back to the site key. That stays. So the precedence of decision 2 reads, per
mode: `member` mode uses the Workspace credential, else the member's Site credential (if the
Workspace switch allows it); `site` mode uses the admin site key only. With the switch off and no
Workspace credential the connector is **not connected** for that member in that Workspace; there
is no fallback to the admin site key (there never was one for a `member` connector).

## 3. Data model

### 3.1 `member_connector_credentials` (new, user-scoped)

| column                                       | type                                           | notes                                        |
| -------------------------------------------- | ---------------------------------------------- | -------------------------------------------- |
| `user_id`                                    | uuid NOT NULL → `users` ON DELETE CASCADE      | the owner; RLS key                           |
| `connector_id`                               | uuid NOT NULL → `connectors` ON DELETE CASCADE |                                              |
| `kind`                                       | text `api_key` \| `oauth`                      | as `connector_grants`                        |
| `sealed`                                     | text, `e1.` envelope, ≤ 16384                  | AAD below                                    |
| `key_id`                                     | text                                           | KEK id, for rotation                         |
| `hint`                                       | text ≤ 16                                      | masked, owner-visible                        |
| `url_sha256`                                 | text, 64 hex                                   | the connector URL the credential was set for |
| `expires_at`                                 | timestamptz NULL                               | OAuth access-token expiry                    |
| `refresh_lease_until`, `refresh_lease_owner` |                                                | KOBE-778 lease, as `connector_grants`        |
| `created_at`, `updated_at`                   | timestamptz                                    |                                              |

Primary key `(user_id, connector_id)` (also the user-led index). Checks as `connector_grants`.

- **RLS:** `ENABLE` + `FORCE`; one policy `user_isolation` for PUBLIC:
  `user_id = NULLIF(current_setting('kaiju.user_id', true), '')::uuid` in `USING` and
  `WITH CHECK`. No break-glass policy (a credential is not content, as for `connector_grants`), no
  legal hold (a credential is not retained content).
- **Grants:** full DML for the app role, confined by RLS like a team table.
- **Tenancy registry:** a third class beside team and site-wide tables, `user` tables
  (`packages/db/src/tenancy/types.ts`), with its own catalog checks (user_id uuid NOT NULL,
  ENABLE + FORCE, exactly the canonical user policy, an index led by user_id) and a user probe
  suite with a fixture per user table.
- **Sealing:** KOBE-107 envelope, context `{teamId: <nil uuid>, kind: "member_site_credential",
recordId: "<user_id>:<connector_id>"}`: it opens only for that user and connector and cannot be
  swapped with a Workspace grant (other kind) or another user's row.
- **URL binding:** `url_sha256` must equal SHA-256 of the connector's current URL for the row to
  count (facts) or open (reveal), the KOBE-303 rule: a URL changed by any path fails closed. The
  sweep in §5.4 then deletes such rows.
- **Backups:** the backup role (`BYPASSRLS` + `pg_read_all_data`, `packages/cli/src/backup.ts`)
  dumps these rows like every other table; they stay sealed (AAD user + connector), so a dump
  holds no usable credential, and a restore keeps them unreadable without the envelope key they
  were sealed with (the same rule as `connector_grants`; docs/backup-restore.md, "Secrets").

### 3.2 `team_connectors.member_site_credentials` (new column)

`boolean NOT NULL DEFAULT true`: the Workspace switch of decision 3. Existing rows get `true`.

### 3.3 `withUser()` and the setting

`packages/db/src/with-user.ts`: `withUser(db, userId, fn)` validates a UUID, opens a transaction,
**refuses when a team or a user is already set** (it never runs inside `withTeam()`, and
`withTeam()` never inside it), and sets `kaiju.user_id` with `set_config(..., true)`. The setting
is new, so it takes the Kaiju name (no installed name to keep). Guards
(`packages/db/src/user-setters.test.ts`):

- only `with-user.ts` sets or names `kaiju.user_id` (tests excluded);
- only allowlisted files call `withUser()`, each with the reason the user id it passes is the
  acting member's own (or a lifecycle job's target): the credential store, the reveal, the
  lifecycle hooks and sweeps. A new caller fails the test until it is reviewed and listed.

No code path reads another user's row for display: Site and Workspace admins see only whether a
member has a Site credential where the member themself is the caller (My area). Admin pages say the
feature exists; they show no per-member credential state.

## 4. Resolution at run time

For a `member`-mode connector, a member, a Workspace:

1. a live Workspace grant (`connector_grants`, today's checks) → used, source `member`;
2. else, if `team_connectors.member_site_credentials` is on: the member's Site credential, if
   present, of the connector's auth kind, URL-bound to the current URL, the member active and
   still a member of the Workspace → used, source `member_site`;
3. else not connected. With the switch off the reason is `workspace_credential_required` ("This
   Workspace needs its own credential for this connector"), shown in the conversation's
   connectors list and My area; the proxy's reveal answers `not_connected`.

The run's connector list (`connectedConnectorNames`, KOBE-449), MCP Apps (MA8), Smart Starter
chips and thread connectors use the same rule from secret-free facts: the Site credential facts are
read in their own `withUser()` transaction (never inside the team transaction) and passed in.

The reveal (`revealCredential`, internal `POST /connectors/:id/grant`) keeps its liveness chain
(connector enabled and active, member active and in the Workspace) inside `withTeam()`, then reads
and opens the Site credential in a separate `withUser()` transaction for the principal's user only
(from the verified sandbox token). `source: "member_site"` is returned to the proxy, which logs it.

Audit of use (decision 6): `mcp.tool_call` and `mcp.app_call` in the Workspace's audit log carry
`credential` = `member` (Workspace grant), `member_site` (Site credential) or `site` (admin key).

## 5. Lifecycle

1. **Set / replace / delete by the member** (My area → Connectors, `/v1/me/site-credentials`):
   allowed for an active connector in `member` mode of the matching auth kind that at least one
   of the member's Workspaces enables (members never see the rest of the registry). Site audit rows `mcp.site_credential.added|replaced|removed`
   (`connectorId`, `name`, `reason?`), never the secret or its hint.
2. **Deactivation** (Site admin or SCIM): the deactivation hook deletes the user's Site
   credentials (reason `deactivated` / `deprovisioned`), and reactivation deletes any left
   (`reactivated`), as KOBE-696 does for Workspace grants. The offboarding sweep is the backstop:
   it visits each deactivated user with `withUser()` and deletes what is left.
3. **Account deletion:** `user_id` cascades (referential actions bypass RLS).
4. **Connector removed, URL changed, auth kind or mode changed:** the rows stop counting at once
   (URL binding, kind and mode checks on every read); the registry change then deletes them in a
   per-user sweep (`withUser()` per user who could hold one), audited `removed` with reason
   `connector_changed`. A partial failure leaves rows that never open; the offboarding sweep
   retries.
5. **Leaving or being removed from a Workspace, Workspace deletion:** no effect on Site
   credentials (decision 4); they simply stop applying in that Workspace.
6. **Key rotation start-up check (KOBE-425):** not counted (no cross-user read exists); a row
   sealed with a lost key fails closed as `unavailable` and the member re-enters it.

## 6. OAuth

- **Sign-in at Site level:** My area → Connectors → "Sign in for all Workspaces" starts the
  existing flow with a Site target: the state is sealed for (user, connector) with kind
  `oauth_state_site` and no team; the callback stores the bundle in the new table (URL-bound) and
  returns to My area. The flow needs no Workspace, but the member must be signed in as the same
  user.
- **Refresh:** the KOBE-778 lease columns live on the Site row; the refresh is the same code with a
  store abstraction (team grant vs Site credential), so two Workspaces' runs on two replicas
  spend the refresh token once. A refresh the server rejects for good deletes the Site row
  (audited `removed`, reason `refresh_rejected`, Site log): every Workspace then shows "not
  connected" and the member signs in once.

## 7. Migration of existing Workspace credentials (decision 7)

Nothing is copied automatically. In My area → Connectors, each connector where the member has a
Workspace credential in the active Workspace and no Site credential offers **Use this for all
Workspaces**. The server opens the Workspace grant (team context, the member's own), re-seals it
for the Site context and stores it in a `withUser()` transaction with one insert that never
replaces an existing Site credential (409 `site_credential_exists`; audited `added` with reason
`promoted`, Site log). Then:

- **API key:** copied. The UI asks **Remove the copy in this Workspace?** (Yes removes the
  Workspace grant with the usual `mcp.grant.removed`; No keeps it, and it keeps taking precedence
  in that Workspace).
- **OAuth sign-in:** moved (coordinator decision after the #891 review; Chris confirmed
  2026-12-09). One refresh token must not be refreshed under two leases, so the Workspace grant is
  deleted right after the Site row is stored (`mcp.grant.removed`, reason `moved_to_site`). A user
  table and a team table cannot share one transaction, so the Site row commits first and the
  Workspace delete follows at once; if that delete fails, running promote again finds the Site
  credential and deletes the Workspace grant anyway (idempotent). The UI says it moves the sign-in before confirming and asks
  nothing after. The old token's refresh state is not preserved or migrated; if the provider then
  rejects the token, the member signs in again once (acceptable: not in production).

## 8. UI and docs

- **My area → Connectors:** per connector, a "For all Workspaces" row (status, hint, Set /
  Replace / Remove, Sign in / Sign out for OAuth) above the Workspace row; the Workspace row shows
  which credential applies here ("Using your Site credential" / "Workspace credential overrides
  your Site credential" / "This Workspace needs its own credential").
- **Workspace admin → Connectors:** the switch "Members may use their Site credential" per
  enabled `member`-mode connector, audited `mcp.connector.team_changed` (`change: member_site_credentials`).
- **Guide:** `connectors-and-apps.md` (members), the Workspace and Site admin connector pages,
  the "For agents" page if it lists credential sources, and a whats-new line.

## 9. Delivery

1. This spec (ac-1).
2. Migration PR: table, column, RLS policy, grants, tenancy class, catalog checks, user probe
   suite and fixture, `withUser()`, the setter guard, the CLAUDE.md exception.
3. Feature PR, stacked: store, resolution, reveal and facts, OAuth, lifecycle, audit, promote,
   routes, My area and Workspace admin UI, guide pages and whats-new (ac-2..ac-5).
