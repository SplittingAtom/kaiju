# Kaiju

Kaiju is a self-hosted platform for one organization and its teams to work with AI agents in
conversation. It runs on your own k3s cluster. Every conversation runs an agent in an isolated
sandbox (gVisor or Kata) with a real filesystem, a shell and Python. The agent can read and write
files, run code, call the tools your teams connect, and ask a person before it does anything that
needs approval. Teams are separated by Postgres row-level security and by Kubernetes namespaces.
The server decides every tool call. Model keys, connector credentials and git tokens never enter a
sandbox.

Kaiju is licensed under Apache-2.0 and installs only with Helm on k3s. There is no
`docker compose`, including for development.

> **Status:** releases through v1.5 (notes in [docs/releases](docs/releases)). v1.5 renamed the
> product to Kaiju; older installs upgrade in place, and some stored names keep the old name on
> purpose ([docs/specs/rename-kaiju.md](docs/specs/rename-kaiju.md)).

## Contents

- [What Kaiju does](#what-kaiju-does)
- [How it fits together](#how-it-fits-together)
- [Security model](#security-model)
- [Setting it up](#setting-it-up)
- [Development](#development)
- [Repository layout](#repository-layout)
- [Documentation](#documentation)
- [Contributing](#contributing)
- [License](#license)

## What Kaiju does

The user guide in [`docs/guide`](docs/guide) describes every feature in detail. Kaiju serves it in
the app at `/docs`, and to agents as `/llms.txt`, `/llms-full.txt` and `/docs/<slug>.md`. The
sections below summarise it, with links to the full pages.

### Conversations

- **Chat with an agent** that works in your own sandbox. Tool calls (reading a file, running a
  command, calling a connector) show as cards you can open. You can stop or steer a run while it
  works. ([Getting started](docs/guide/getting-started.md),
  [Writing messages](docs/guide/chat/composer.md))
- **A composer with attachments, `@file` mentions and slash commands.** You can choose the model
  and thinking level for each conversation and rate answers.
- **Threads:** search, folders, archive, restore, export, and a map of the files each thread used.
  ([Threads panel](docs/guide/chat/threads-panel.md))
- **Sharing, forks and a conversation tree:** share a thread with a project or team, fork it from
  any point, and move between branches after edits and regenerations.
  ([Sharing and branches](docs/guide/chat/sharing-and-branches.md))
- **Context viewer:** exactly what the model was sent, formatted or raw, with token counts and run
  statistics. ([Context panel](docs/guide/chat/context-panel.md))
- **Artifacts:** documents, charts, code, and HTML or SVG rendered in a locked-down frame, shown in
  tabs in the centre column.
- **Command palette and keyboard shortcuts.**
  ([Keyboard shortcuts](docs/guide/reference/keyboard-shortcuts.md))

### Files, projects and git

- **Workspaces** are the tenant boundary. Each team works in one, and a person can belong to
  several. **My files** (the scratchspace) is each member's own persistent `/workspace` volume.
  ([Workspaces and projects](docs/guide/files/workspaces-and-projects.md))
- **Projects** are shared units of work with versioned files. Project roles are owner, editor and
  reader; you check out a project to edit it, then commit. Projects can be mounted into a
  conversation.
- **Git organizations:** a Workspace admin connects GitHub, GitHub Enterprise Server, Gitea or
  Forgejo with a GitHub App or an access token. Agents clone, commit and push without ever holding
  the credential, and the git host tools (pull requests, issues, comments) ask for approval.
  ([Git organizations](docs/guide/admin/git-organizations.md),
  [Working with git](docs/guide/for-agents/working-with-git.md))
- **File editor:** Save As, a Rendered/Raw switch, code completion, and review of the agent's
  proposed edits. ([File editor](docs/guide/files/file-editor.md))
- **Notebooks and Python:** run Jupyter notebooks and `.py` files on a live kernel in the sandbox.
  ([Notebooks](docs/guide/files/notebooks.md))
- **Storage limits per file, scratchspace, project and Workspace**, with a durable copy of every
  workspace in S3. ([Storage limits](docs/guide/files/storage-limits.md))

### Agents, skills and memory

- **Agents** combine a system prompt, a model, skills, connectors, tool rules and an approval
  mode. There are personal, team and Site rosters with immutable versions, and agents can run on a
  schedule. A gallery of starter agents is included. ([Agents](docs/guide/agents/agents.md))
- **Skills** are packaged instructions and scripts (`kaiju.skill.yaml`). You write and test them
  in the Workbench, then promote them from personal to team to Site. Imported skills are scanned
  statically before they can be used. ([Skills](docs/guide/agents/skills.md))
- **Memory:** short memories you keep for one Workspace or all of them, and notes the agent
  writes. Memories are found by meaning when pgvector is installed, by words otherwise. "Learn from this chat"
  suggests new memories. Members can propose memories to the Workspace or the Site, and memory
  stewards curate them. ([Memory](docs/guide/memory.md))

### Tools, internet and approvals

- **MCP connectors:** remote Streamable HTTP MCP servers registered by site admins and enabled per
  team (read-only, all, or custom). Members connect their own account (OAuth) or add their own key.
  Tools are pinned. ([Connectors and apps](docs/guide/connectors-and-apps.md))
- **MCP Apps:** interactive `ui://` cards from connector tools, shown in answers, the artifact
  column or the rail. ([Building MCP Apps](docs/guide/building-mcp-apps.md))
- **Approvals:** policy rules decide when a person must allow a tool call. Approvals are
  HMAC-signed over the run, the tool call and its exact input, and remembered approvals can be
  revoked. ([Approvals](docs/guide/internet-and-approvals/approvals.md))
- **Internet access** is denied by default. Site admins set a ceiling, team admins enable domains
  within it, and members can request access from a blocked-site card. Header injection lets a
  team use a private package index without the token entering the sandbox.
  ([Internet access](docs/guide/internet-and-approvals/internet-access.md))

### Models and budgets

- **Any provider through Bifrost:** OpenAI, Anthropic, Gemini, Ollama or any OpenAI-compatible
  endpoint (vLLM and others). Site admins publish a catalog of aliases (such as `fast` or
  `smart`), and team admins enable some of them and choose a default.
  ([Models](docs/guide/models.md))
- **Budgets and spend tracking** per team, with per-model output limits and context windows.

### Administration

- **Site console:** people, teams, models, connectors, the egress ceiling, the policy floor, Site
  memory, appearance, legal holds, audit, break-glass access, backups, and Workspace deletion with
  approval and a 30-day read-only period.
  ([Site admin](docs/guide/admin/site-admin.md))
- **Team console:** members and roles (member, contributor, team admin), memory stewards, models,
  budgets, connectors, egress, policy, agents and skills.
  ([Team admin](docs/guide/admin/team-admin.md))
- **Health and usage tiles, active sessions with CPU and memory, and "Needs your attention"
  cards** on both console home pages.
- **Admin from a conversation:** with the built-in `kaiju` connector, agents read and change
  settings, each change behind an approval card.
  ([Admin from a conversation](docs/guide/admin/admin-from-a-conversation.md))
- **Sign-in:** password, passkeys and authenticator-app two-factor; single sign-on with Microsoft
  Entra ID or any OpenID Connect provider, access mappings from app roles or groups to teams, SCIM
  provisioning, and a break-glass local sign-in. Sign-up is by invitation only.
  ([Single sign-on](docs/guide/admin/single-sign-on.md))
- **Branding:** site name, logo, favicon and six contrast-checked style presets, in light and
  dark. ([Appearance](docs/guide/appearance.md), [theming](docs/theming.md))
- **Operations:** audit log with SIEM forwarding, Prometheus metrics with a starter Grafana
  dashboard, OpenTelemetry tracing (metadata only), retention sweeps, and `kaiju backup` /
  `kaiju restore`. ([Metrics](docs/metrics.md), [tracing](docs/tracing.md),
  [audit log](docs/audit-log.md), [backup and restore](docs/backup-restore.md))

## How it fits together

```mermaid
flowchart LR
  browser[Browser] --> web[web<br/>Next.js]
  web --> server[server<br/>Hono API, policy, runs]
  server --> pg[(Postgres 17<br/>RLS, LISTEN/NOTIFY)]
  server --> s3[(S3 bucket)]
  server --> k8s[Kubernetes API<br/>agent-sandbox]
  subgraph team[Team namespace kaiju-team-&lt;slug&gt;]
    sandbox[Sandbox pod, gVisor/Kata<br/>Pi + kaiju-sandbox-agent]
  end
  sandbox -- dial-out WSS --> server
  sandbox --> gw[model-gateway] --> bifrost[Bifrost] --> providers[Model providers]
  sandbox --> mcp[mcp-proxy] --> mcpservers[MCP servers]
  sandbox --> egress[egress-proxy] --> internet[Allowed sites]
  scheduler[scheduler] --> pg
```

- **web** (`apps/web`): the Next.js and assistant-ui app, including the consoles and the guide.
- **server** (`services/server`): REST and SSE API, authentication (Better Auth), the run
  orchestrator, the policy engine and approvals, sandbox orchestration, and the reconcilers that
  keep Bifrost and team namespaces in step. A **scheduler** runs scheduled agents and background
  jobs.
- **Sandbox:** one per member per team, created through the
  [agent-sandbox](https://github.com/kubernetes-sigs/agent-sandbox) controller from
  `images/sandbox` (Python 3.12, Node 24, Pi 1.10 in RPC mode, the data stack). It dials out to the
  server over WSS, accepts no inbound connections, has no DNS, and sleeps when idle while keeping
  its volume.
- **model-gateway** (`services/model-gateway`) checks a sandbox's session token and forwards
  inference to **Bifrost** with the member's virtual key. Kaiju owns Bifrost's configuration and
  pushes it there.
- **mcp-proxy** (`services/mcp-proxy`) adds connector credentials, applies exposure and pinning,
  and asks the server about every tool call.
- **egress-proxy** (`services/egress-proxy`) is the only way out to the internet: HTTPS
  `CONNECT` against each team's allowlist, with private addresses refused, no TLS interception,
  and header injection over its own TLS for configured domains.
- **Postgres** is the durable record for everything. `LISTEN/NOTIFY` carries fan-out hints; there
  is no Redis.

## Security model

These rules are enforced in code, in the chart and in review:

- **No isolation, no agents.** The chart, a pre-install hook, the server (at startup, every minute
  and before each piece of agent work) and the scheduler all check that the sandbox RuntimeClass
  has a gVisor (`runsc`) or Kata (`kata*`) handler. There is no bypass mode.
- **Secrets never enter sandboxes.** Models are reached through the gateway with a short-lived
  session token, MCP through `mcp-proxy`, the internet through `egress-proxy`, and git through the
  server. Admission policies forbid team pods from mounting Secrets or service account tokens.
- **Tenant isolation in the database.** Every team table has `team_id NOT NULL` and forced
  row-level security keyed on a transaction-local setting. The app connects as a non-owner role,
  and a cross-team probe suite runs on every migration.
- **The server decides every tool call,** whether it comes from the sandbox or from an MCP tool.
  Approvals are signed and bound to the exact input.
- **Network:** each team namespace has a default-deny NetworkPolicy and a ResourceQuota, and
  sandboxes can reach only the server's sandbox port and the three proxies.
- **Stored credentials** (provider keys, connector keys, git tokens, injected headers) are sealed
  with AES-256-GCM using per-record envelope encryption that supports key rotation. The API only
  accepts writes for them, and their values are never logged or audited.
- **Dependencies** are restricted to the MIT, Apache, BSD and MPL licence families
  ([docs/licensing.md](docs/licensing.md)), and images run as non-root (`USER 1000:1000`).

## Setting it up

The full operator guide is **[docs/install.md](docs/install.md)**. It covers every Helm value,
optional component and upgrade note. The steps below are the short path to a first chat.

### Prerequisites

| Requirement                  | Notes                                                                                                                                  |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| k3s ≥ 1.30 and Helm 3        | Single-node k3s is enough. Traefik and cert-manager are used when present.                                                             |
| An isolation runtime         | gVisor (`runsc`) or Kata (`kata*`) on every node that runs sandboxes.                                                                  |
| agent-sandbox controller     | Installed with `scripts/install-agent-sandbox.sh`.                                                                                     |
| Postgres 17                  | External, or bundled through CloudNativePG (`postgres.mode=cnpg`, operator required). pgvector is optional (memory search by meaning). |
| S3-compatible object storage | External only. It holds the durable copy of every workspace.                                                                           |
| SMTP relay                   | For invitations, password resets and notices.                                                                                          |
| Registry access              | Images are on `ghcr.io/splittingatom`; set `global.imagePullSecrets`.                                                                  |
| A model provider             | An API key for a hosted provider, or an OpenAI-compatible endpoint such as Ollama or vLLM.                                             |

### 1. Prepare the cluster

Install gVisor on every node (as root, one node at a time), then create the RuntimeClass and the
agent-sandbox controller once per cluster:

```bash
sudo scripts/install-gvisor-k3s.sh
kubectl apply -f charts/kaiju/runtimeclass-gvisor.yaml
scripts/install-agent-sandbox.sh
```

To check, run a pod with `runtimeClassName: gvisor` that runs `dmesg`; its output should include
`Starting gVisor...`. Also cap processes per pod on every node (k3s:
`--kubelet-arg=pod-max-pids=4096`).

### 2. Create the Secrets and install the chart

```bash
kubectl create namespace kaiju
kubectl -n kaiju create secret docker-registry ghcr-pull \
  --docker-server=ghcr.io --docker-username=<user> --docker-password=<read:packages token>

# External Postgres: an app-role URL (non-owner, NOSUPERUSER NOBYPASSRLS) and an owner URL for migrations.
kubectl -n kaiju create secret generic kaiju-db \
  --from-literal=app-url='postgres://<app-role>:...@db:5432/kaiju' \
  --from-literal=migrate-url='postgres://<owner-role>:...@db:5432/kaiju'

kubectl -n kaiju create secret generic kaiju-s3 \
  --from-literal=access-key-id=... --from-literal=secret-access-key=...

# Only if your SMTP relay needs AUTH.
kubectl -n kaiju create secret generic kaiju-smtp \
  --from-literal=username=... --from-literal=password=...

helm install kaiju charts/kaiju -n kaiju \
  --set global.imagePullSecrets[0].name=ghcr-pull \
  --set ingress.host=kaiju.example.com \
  --set ingress.tls.clusterIssuer=letsencrypt \
  --set postgres.external.existingSecret=kaiju-db \
  --set s3.endpoint=https://s3.example.com --set s3.bucket=kaiju --set s3.existingSecret=kaiju-s3 \
  --set smtp.host=smtp.example.com --set smtp.from='Kaiju <kaiju@example.com>' \
  --set smtp.existingSecret=kaiju-smtp
```

Install and upgrade with `--wait`: migrations run in a hook Job as the database owner, and the
server waits for them. The chart generates its other Secrets (the auth secret,
the envelope key, the session-token keys and the model keys). **Copy them into your secret store
now:** backups never contain them, and losing the envelope key makes every stored credential
unreadable ([the list](docs/backup-restore.md#secrets)).

When upgrading, run `helm get values kaiju -n kaiju -o yaml > values.yaml`, then
`helm upgrade ... -f values.yaml --reset-values`. Do not use `--reuse-values`: it keeps the old
chart's defaults. Read the [upgrade notes](docs/install.md#upgrade-notes) and the release notes
first.

### 3. First run: to the first chat

1. **Create the Owner.** Open `https://<ingress.host>/setup` and enter the setup token:
   ```bash
   kubectl -n kaiju get secret kaiju-auth -o jsonpath='{.data.setup-token}' | base64 -d
   ```
   Setup runs once. After that, `/setup` is closed.
2. **Add a model.** Site console → **Models and providers**: add a provider and its key, then a
   catalog model with an alias (for example `fast`). Bifrost picks the change up within seconds.
3. **Create a team.** Site console → **Teams**: enter a slug, a name and the team admin. The
   server creates the namespace `kaiju-team-<slug>` and its policies itself.
4. **Enable the model for the team.** Team console → **Models**: enable it and make it the
   default. Invite members from **Members**.
5. **Start a chat.** The first message wakes the member's sandbox (a cold start under gVisor).
   Later chats reuse it.

If the first chat fails, check that the team has a default model and that the gateway shows as in
sync, then run `kubectl -n kaiju-team-<slug> get pods,events`. The
[troubleshooting page](docs/guide/reference/troubleshooting.md) covers common problems.

### 4. Optional setup

| What                                        | Where to read                                                                                  |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Internet access for agents (egress ceiling) | [Egress](docs/install.md#egress)                                                               |
| MCP connectors                              | [MCP connectors](docs/install.md#mcp-connectors)                                               |
| Single sign-on (Entra ID, OIDC) and SCIM    | [Single sign-on](docs/install.md#single-sign-on-microsoft-entra-id-or-oidc)                    |
| Git organizations                           | [Git for connected organizations](docs/install.md#git-for-connected-organizations)             |
| Memory search (pgvector, embeddings)        | [Vector search for memory](docs/install.md#vector-search-for-memory-pgvector)                  |
| Bundled Postgres (CloudNativePG)            | [Bundled Postgres](docs/install.md#bundled-postgres-cloudnativepg)                             |
| Branding and theming                        | [Branding and theming](docs/install.md#branding-and-theming)                                   |
| Replicas, disruption budgets, rate limits   | [Replicas](docs/install.md#replicas-disruption-budgets-and-spread)                             |
| Prometheus metrics and Grafana dashboard    | [Metrics](docs/install.md#metrics-prometheus)                                                  |
| Audit forwarding to a SIEM                  | [Audit forwarding](docs/install.md#audit-forwarding-siem)                                      |
| Private certificate authorities             | [Private CAs](docs/install.md#private-certificate-authorities)                                 |
| Sandbox sizing, quotas, warm pools, storage | [Sandboxes](docs/install.md#sandboxes), [workspace storage](docs/install.md#workspace-storage) |
| Rancher-managed clusters                    | [Sandboxes](docs/install.md#sandboxes) (`rancher.enabled`)                                     |
| Backup and restore                          | [docs/backup-restore.md](docs/backup-restore.md)                                               |

## Development

Development runs on k3s too, locally through k3d and Tilt. Full details are in
[docs/development.md](docs/development.md).

**Prerequisites:** Node 24 (`.nvmrc`), pnpm 12 (pinned in `packageManager`; use
`npx pnpm@12.30.1` if your global pnpm is older), Docker (local, or remote through
`DOCKER_HOST=ssh://user@host`), k3d, kubectl, Helm 3 and Tilt.

```bash
pnpm install
pnpm build          # turbo: packages build before their dependents
pnpm test           # vitest in every package
pnpm lint
pnpm typecheck
pnpm format:check
pnpm license:check  # licence policy and the third-party inventory
pnpm verify         # the above for what the branch affects vs origin/main, plus every repo guard;
                    # runs DB tests when KAIJU_TEST_DATABASE_URL is set (docs/parallel-work.md)
pnpm verify:full    # the same over every package (the merge queue always runs everything)
```

Run one package's tests, one file or one test by name:

```bash
pnpm --filter @kaiju/server test
pnpm --filter @kaiju/server exec vitest run src/core/app.test.ts
pnpm --filter @kaiju/server exec vitest run -t "healthz"
```

Database tests (`*.db.test.ts`) need a Postgres 17 with pgvector:
`KAIJU_TEST_DATABASE_URL=postgres://... pnpm test:db`.

Local cluster:

```bash
scripts/dev-cluster.sh   # k3d cluster "kaiju" with gVisor, agent-sandbox and a local registry
tilt up                  # builds the images, deploys the chart and a dev Postgres; web on http://localhost:3000
```

Build every image and check that it runs as non-root with `pnpm images:check`. The four Node
services share `services/Dockerfile` (`--build-arg SERVICE=<svc>`), and the web app uses
`apps/web/Dockerfile`.

## Repository layout

| Path                      | What it is                                                                     |
| ------------------------- | ------------------------------------------------------------------------------ |
| `apps/web`                | Next.js 16 and assistant-ui web app: chat, files, consoles, `/docs`            |
| `services/server`         | API server: REST and SSE, auth, runs, policy, sandbox orchestration, scheduler |
| `services/sandbox-agent`  | Sandbox main process: dial-out WSS and the Pi RPC bridge                       |
| `services/model-gateway`  | Checks sandbox session tokens and forwards inference to Bifrost                |
| `services/mcp-proxy`      | Sandbox-facing MCP proxy: credentials, exposure, pinning, policy re-check      |
| `services/egress-proxy`   | Default-deny egress proxy with per-team allowlists and header injection        |
| `packages/protocol`       | Shared contracts: event stream, sandbox wire, run orchestrator, policy         |
| `packages/db`             | Drizzle schema, migrations, RLS policies, cross-team probe suite               |
| `packages/cli`            | Operator CLI: `kaiju backup`, `restore`, SSO and Workspace deletion tools      |
| `packages/guide`          | Builds `docs/guide` into the in-app guide and `llms.txt`                       |
| `packages/session-token`  | Ed25519 session tokens shared by the server and the verifying services         |
| `packages/skill-scanner`  | Static scanner for skill bundles                                               |
| `packages/telemetry`      | OpenTelemetry tracing (metadata-only spans)                                    |
| `packages/agent-file`     | Agent Markdown file format: schema, parse, export                              |
| `packages/address-policy` | Address ranges both proxies refuse                                             |
| `images/`                 | Sandbox, Bifrost, skill-scan and Orbit eval images                             |
| `charts/kaiju`            | The Helm chart                                                                 |
| `tools/license-check`     | Dependency licence policy and inventory                                        |
| `docs/`                   | Install, operations, specs, release notes and the user guide                   |

## Documentation

- **Users and agents:** [`docs/guide`](docs/guide), served at `/docs` and as `/llms.txt`.
- **Operators:** [install](docs/install.md), [backup and restore](docs/backup-restore.md),
  [metrics](docs/metrics.md), [tracing](docs/tracing.md), [audit log](docs/audit-log.md),
  [rate limits](docs/rate-limits.md), [release notes](docs/releases).
- **Developers:** [development](docs/development.md), [design specs](docs/specs),
  [licensing](docs/licensing.md), [approvals](docs/approvals.md), [agents](docs/agents.md),
  [skill packages](docs/skill-package.md).

## Contributing

- Run `pnpm verify` before opening a pull request (`pnpm verify:full` checks every package).
  Changes to policy or the database also need `pnpm test:db`.
- Any change that alters what a member, admin or in-sandbox agent sees or can do also updates
  [`docs/guide`](docs/guide) in the same pull request.
- New dependencies must be MIT, Apache, BSD or MPL licensed. Run `pnpm licenses:update` and commit
  the regenerated `THIRD_PARTY_LICENSES.md` and `NOTICE`.
- Infrastructure details (host names, addresses, credentials) never go into tracked files; CI
  checks for them.
- Commit messages use `<type>: <description>` (`feat`, `fix`, `refactor`, `docs`, `test`,
  `chore`, `perf`, `ci`).

## License

Apache-2.0. See [LICENSE](LICENSE), [NOTICE](NOTICE) and
[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
