# Backup and restore

`kaiju backup` and `kaiju restore` (spec D31) back up Kaiju's durable record (Postgres) together
with a manifest of the objects in the external S3 bucket. Sandbox volumes are not backed up because
they are rebuildable working copies (spec D15).

The Site console's **Backup and restore** page shows what the site itself knows: the last
restore (from `platform.restore.completed` in the audit log) and whether the deleting jobs are
paused. It cannot show the last backup, because a backup never writes to the site; record each
backup's fingerprint and time yourself (see [Back up](#back-up)).

## What a backup contains

A backup is a new directory (mode `0700`, files `0600`). Every backup is **encrypted and signed**
with the operator's backup key. There is no plaintext mode.

| File                | Contents                                                                                                          |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `database.dump.enc` | `pg_dump` custom-format **data** of every table in `public`, AES-256-GCM encrypted (schema comes from migrations) |
| `objects.jsonl.enc` | Every object in the S3 bucket (key, size, ETag), AES-256-GCM encrypted                                            |
| `manifest.json`     | Format, time, Postgres versions, applied migrations, per-table row counts, coverage, ciphertext checksums, IVs    |
| `manifest.json.sig` | HMAC-SHA256 of `manifest.json`                                                                                    |

- **New tables are included automatically.** Every table in `public` is backed up unless it is on
  the short exclusion list in `packages/cli/src/excluded.ts`.
  Site branding is therefore included: the logo, dark logo and favicon (`site_branding_assets`)
  and the `branding.*` rows of `site_settings` (name, `show_name`, style, `logo_theme_color`).
- **Coverage is checked.** The backup refuses to run when data exists that a dump of `public`
  would skip: tables, materialized views or foreign tables in other schemas (apart from Kaiju's
  migration bookkeeping in `drizzle`), and large objects. The manifest records that this check
  ran.
- **Not backed up (by design):**

  | Table                  | Why                                                                                                                    |
  | ---------------------- | ---------------------------------------------------------------------------------------------------------------------- |
  | `sessions`             | bearer session tokens; after a restore everyone signs in again                                                         |
  | `verifications`        | one-time email-verification and password-reset tokens                                                                  |
  | `jwks`                 | JWT signing keys of a removed plugin (KOBE-785); unused, kept until a migration drops the table                        |
  | `rate_limits`          | throwaway counters                                                                                                     |
  | `kobe_rate_limits`     | throwaway counters and password-reset email claims (KOBE-809)                                                          |
  | `session_active_teams` | per-session pointer to the active team; it references `sessions`, so its rows could not be restored                    |
  | `session_sso_contexts` | how a session signed in through SSO (provider, MFA proof); it references `sessions`, so its rows could not be restored |

- **Schema, grants and the migration journal are not in the dump.** The target gets them from
  Kaiju's own migrations (`helm install`). Objects therefore stay owned by the owner role, and the
  app role keeps exactly the grants matrix and RLS policies of that release.
- **Snapshot consistency.** Row counts, the migration journal, blob references and the dump all
  come from one exported Postgres snapshot. The bucket is listed right after that snapshot is
  taken. While it runs, the backup holds the migration lock (shared): an upgrade's migration Job
  waits and fails after 10 s, so don't upgrade during a backup.

### Encryption and the backup key

Generate the key once and keep it in your secret store, next to the Kubernetes Secrets. **Without
the key, a backup cannot be restored.**

```bash
openssl rand -base64 32 > kaiju-backup.key && chmod 600 kaiju-backup.key
export KAIJU_BACKUP_KEY_FILE=$PWD/kaiju-backup.key     # or KAIJU_BACKUP_KEY=<the key>, never argv
```

The key must be at least 32 bytes of random data, given as base64 or hex. Keys with fewer than 16
distinct byte values are refused because they look typed or patterned. `kaiju` warns when the key
file is readable by group or others.

Each backup draws a random salt and uses HKDF-SHA256 to derive two keys from it: an AES-256-GCM key
for the files and an HMAC-SHA256 key for the manifest. Because the manifest records each file's
ciphertext checksum, its signature covers the whole backup. Before running any tool, a restore:

1. verifies the manifest signature,
2. checks the file checksums, and
3. decrypts the files in full and checks their GCM tags, writing into a private (`0700`)
   temporary directory that it deletes afterwards.

A modified file, a re-written manifest, a missing signature, a bad GCM tag or the wrong key are
all refused at this point.

`psql` runs without `psqlrc` and with `ON_ERROR_STOP`. The client must be 17.6+, so that
`pg_restore` wraps its script in `\restrict <key>` and psql refuses meta-commands (such as `\!`)
from inside the archive. As defence in depth, `kaiju` holds the script back until it has seen that
the script starts with `\restrict`. It also refuses to commit unless the script ends with the
matching `\unrestrict`.

**Where the plaintext lives during a restore.** The decrypted dump sits in a private temporary
directory for the length of the restore. That directory is `KAIJU_TMPDIR` if set, otherwise the OS
temp directory, and it is deleted:

- at the end of the restore, whether it succeeds or fails;
- on `SIGINT`, `SIGTERM` or `SIGHUP` (Ctrl-C, a Job deadline, pod deletion), after which `kaiju`
  exits non-zero and Postgres rolls back.

A `SIGKILL` cannot be caught. Point `KAIJU_TMPDIR` at memory-backed storage so the plaintext never
reaches a disk:

- Linux: `/dev/shm`, or any tmpfs.
- Kubernetes Job: an `emptyDir` with `medium: Memory`, sized to hold the dump (`sizeLimit`). It
  counts against the pod's memory limit.

**Limits.** Each file is a single AES-256-GCM message, and GCM caps one message at just under
64 GiB. A database whose compressed dump is larger than that is not supported by this format.

### Secrets

A backup file never holds plaintext, because everything is encrypted under the backup key. Once
decrypted, the dump contains every backed-up table, **including `accounts`**. Kaiju's single
sign-on stores no identity-provider tokens there (or anywhere); should a future sign-in method
store OAuth tokens in `accounts`, they would be in the dump too, protected only by the backup
encryption. The test suite seeds such tokens and asserts exactly this. Inside the encryption:

| Data                                          | Inside the backup as                                       |
| --------------------------------------------- | ---------------------------------------------------------- |
| Passwords                                     | scrypt hashes (`accounts.password`)                        |
| TOTP secrets and backup codes                 | ciphertext under the **auth secret** (`two_factors`)       |
| SSO: identity-provider tokens                 | none: Kaiju stores no access, refresh or ID tokens         |
| SSO: client secrets (console providers)       | ciphertext under the **envelope key** (`sso_providers`)    |
| SSO: SCIM tokens                              | SHA-256 hashes (`scim_tokens`)                             |
| OAuth tokens in `accounts` (none today)       | **as stored** (plaintext inside the encrypted dump)        |
| Connector grants and site-wide connector keys | ciphertext under the **envelope key** (spec D27, D28)      |
| Model provider API keys, virtual keys         | ciphertext under the **model keys** Secret (KOBE-40)       |
| Egress header values (KOBE-39)                | ciphertext under the **egress header** Secret              |
| Sessions, reset tokens, JWT keys, rate limits | not included (absent even from the decrypted dump; tested) |

Even so, a backup holds personal data (names, e-mail addresses, and conversations once they
exist). Restrict who can read the backup files and who can read the key.

**The Kubernetes Secrets are not in the backup**, and a restore needs the ones that hold key
material: data in Postgres is sealed or signed with them, and a site installed with new values
cannot open it. The chart generates each of these (kept across upgrades and uninstalls) unless you
give your own through its values key. When you install, copy every one into your secret store:

| Secret (generated name)            | Values key to reuse it                 | Keys                                                                                                                                               | Without the same value after a restore                                                                                                |
| ---------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `<release>-auth`                   | `auth.existingSecret`                  | `secret`, `setup-token`                                                                                                                            | Every enrolled TOTP factor is unusable. Rotating it is not supported.                                                                 |
| `<release>-envelope-key`           | `envelope.keySecret`                   | `key`, `key-previous` during a rotation (KOBE-107)                                                                                                 | Every stored credential (connector grants, site-wide connector keys) is unreadable; decrypts fail closed and users must reconnect.    |
| `<release>-model-keys`             | `bifrost.keysSecret`                   | `provider-keys`, `virtual-keys` (and `-previous`), `bifrost-admin-password`, `bifrost-encryption-key`                                              | The model provider API keys and members' virtual keys can't be opened: no run reaches a model until the Owner enters every key again. |
| `<release>-egress-headers`         | `egressProxy.headerSecret`             | `secret`, `secret-previous` during a rotation (KOBE-39)                                                                                            | Header values team admins set for egress domains can't be opened; they must be entered again.                                         |
| `<release>-sandbox-session-keys`   | `sandbox.sessionKeysSecret`            | `<audience>.key` and `.pub` per audience (KOBE-513), `trace-span` (KOBE-521; add one, ≥ 32 bytes, when restoring an older backup), `approval-hmac` | Approvals allowed but not yet used are void (`approval-hmac`); sandbox session tokens are simply issued again.                        |
| `<release>-mcp-proxy-internal`     | `mcpProxy.internalKeySecret`           | `key`                                                                                                                                              | Nothing: no data is sealed with it, a new one works at once. Copy it anyway, so one procedure covers every Secret.                    |
| `<release>-egress-proxy-internal`  | `egressProxy.git.internalKeySecret`    | `key` (KOBE-763)                                                                                                                                   | Nothing: no data is sealed with it, a new one works at once. Copy it anyway, so one procedure covers every Secret.                    |
| `<release>-model-gateway-internal` | `telemetry.gatewayInternalKeySecret`   | `key` (KOBE-643)                                                                                                                                   | Nothing: no data is sealed with it, a new one works at once. Copy it anyway, so one procedure covers every Secret.                    |
| `<release>-scheduler-internal`     | `telemetry.schedulerInternalKeySecret` | `key` (KOBE-932)                                                                                                                                   | Nothing: no data is sealed with it, a new one works at once. Copy it anyway, so one procedure covers every Secret.                    |
| `<release>-db-app` (CNPG only)     | `postgres.cnpg.existingAppSecret`      | `username`, `password`                                                                                                                             | The bundled database's app credentials; with your own Postgres they are your database credentials.                                    |

Restore each with a new name and point the fresh install's values key at it (see
[Restore onto a fresh cluster](#restore-onto-a-fresh-cluster), step 1). A server started with a
Secret that is not the one the data was written with says so at start, one error line per kind of
sealed value, naming the Secret to put back (`... were sealed with a key this server does not
hold, so they cannot be opened ...`); nothing is decrypted, and the values stay as they were until
the right Secret is back. `charts/kaiju/tests/backup-secrets.test.ts` fails when the chart
generates a Secret this table does not list.

Export them to your secret store, never to a file in shell history or the backup bucket, for
example (release `kaiju` in namespace `kaiju`):

```bash
umask 077
for s in auth envelope-key model-keys egress-headers sandbox-session-keys mcp-proxy-internal egress-proxy-internal model-gateway-internal scheduler-internal; do
  kubectl -n kaiju get secret "kaiju-$s" -o json > "/secure/kaiju-$s.json"
done
```

`kaiju backup` cannot include them: the CLI talks to Postgres and S3 only, and bundling the keys with
the ciphertext they protect would defeat the separation.

Secrets you created yourself and named in values are not in the table above but belong in the
same store: the client secrets of single sign-on providers declared in Helm
(`auth.sso.providers[].clientSecretSecret`) and a private CA bundle (`server.extraCaBundle`).

### Single sign-on and SCIM

| Table                                  | In the backup                                                                                                                       |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `sso_providers`                        | yes; a console provider's client secret sealed under the envelope key, a Helm provider's secret not at all (it stays in its Secret) |
| `sso_identities`                       | yes: who is linked to which provider identity (`oid`/`sub`), and how                                                                |
| `sso_access_mappings`                  | yes                                                                                                                                 |
| `sso_link_expectations`                | yes (expected links still pending)                                                                                                  |
| `scim_tokens`                          | yes, as SHA-256 hashes with their revoked state                                                                                     |
| `scim_groups`, `scim_group_members`    | yes (empty until SCIM Groups ship)                                                                                                  |
| `users.deactivated_via`, `setup_owner` | yes: who deactivated a user (an admin or SCIM) and which account is the break-glass setup Owner                                     |
| `session_sso_contexts`                 | no (see above): SSO sessions end like every other session                                                                           |

After a restore:

- **Rotate every SCIM token.** The hashes are the ones of backup time, so a token revoked since
  then works again until you revoke it once more: Site console → Single sign-on → SCIM →
  **Rotate**, put the new token in Entra's provisioning settings, then **Revoke** the old one.
- Console providers need the same envelope key (`envelope.keySecret`), or their client secrets
  can't be opened and their sign-in fails until a site admin enters the secret again. Helm
  providers need their `clientSecretSecret` and are re-applied from the chart at start.
- SCIM changes Entra made after the backup (new, renamed or deactivated people) are not in the
  restored database. Entra's next provisioning cycle sends them again for the people it knows
  changed; to be sure, use **Restart provisioning** on the enterprise application.
- Everyone signs in again, through SSO or locally.

- The backup key, the S3 credentials and the database credentials.

### Object storage

The backup does not copy S3 objects; spec D31 settles this. Object durability is the bucket's job:
**enable bucket versioning (or replication)**, so that objects deleted or overwritten by mistake
can be recovered, **with lifecycle rules** that expire noncurrent versions after 30 days, clean up
expired delete markers and abort incomplete multipart uploads after a few days (the rules and an
example are in [install.md, Object storage](install.md#object-storage-s3)).

The trade-off: Kaiju's deletes (thread purges, Trash, offboarding, retention periods) are plain
`DeleteObject` calls, so on a versioned bucket the bytes stay recoverable as noncurrent versions
for the noncurrent period, and are erased from storage only when it ends. Without a
noncurrent-version expiry they are never erased, which defeats Kaiju's retention and erasure
promises; the server logs a warning at start when it finds that configuration. A restore within
the period can recover objects deleted after the backup was taken (restore their noncurrent
version), which is the point of the window.

Object lock is optional: governance mode only, with a retention period no longer than the
noncurrent period (30 days). Compliance mode is advised against: its locks cannot be shortened,
so deleted data could not be erased before they end.

The backup records what existed. It also checks, inside its Postgres snapshot, that every object
key stored in a blob-ref column is in that listing, and refuses to continue otherwise. Blob-ref
columns are listed in `BLOB_REF_COLUMNS` (`packages/db/src/blob-refs.ts`); tables that store object
keys add their column there. The restore compares the bucket with the listing. A missing object,
or one whose size or ETag differs, stops the restore unless you pass `--allow-object-mismatch`.
Objects in the bucket that are not in the backup are left alone.

`--no-objects` skips the listing at backup time or the check at restore time, and prints a
warning either way. Without it, a restore refuses to run when the backup has a listing but no
object storage is configured.

### A deleted Workspace in backups

Deleting a Workspace (Site console › Teams, see the guide's
[Deleting a workspace](guide/admin/site-admin.md#deleting-a-workspace)) does not reach into
backups. Its data stays in every `kaiju backup` taken before the deletion, in CloudNativePG or
managed Postgres backups, and in the bucket's noncurrent versions, until your own retention
removes them (for the bucket, the noncurrent expiry above: 30 days recommended). The deletion
dialog and the guide tell site admins so. If the data must be gone sooner, shorten or prune those
backups yourself.

There is no per-Workspace restore. Restoring a backup taken before the deletion brings the whole
site back to that moment, the Workspace included, with its state then (active, pending deletion,
or part-way through deleting). Its files are then missing from the bucket unless their noncurrent
versions are still there (restore those versions first), and the restore stops on the missing
objects unless you pass `--allow-object-mismatch`. That is the only way to undo a deletion once it
has started. Set `retention.paused: true` before scaling back up ([install.md](install.md#backup-and-restore)):
it also pauses the Workspace deletion job, so a Workspace restored in the middle of its deletion
is not deleted again before you decide; turn it off once you have checked, and cancel the
deletion in the Site console if it is still in its grace period.

## Requirements

- **PostgreSQL client 17.6 or newer** (`pg_dump`, `pg_restore`, `psql`), either on `PATH` or in the
  directory named by `KAIJU_PG_BIN_DIR`:
  - Debian/Ubuntu: `postgresql-client-17` from PGDG.
  - macOS: `brew install libpq`, then `KAIJU_PG_BIN_DIR=$(brew --prefix libpq)/bin`.

  The client must not be older than the server, and a restore needs the same client as the backup
  or a newer one.

- The CLI: run `pnpm install && pnpm build`, then `node packages/cli/dist/cli.js` (called `kaiju`
  below).
- Network access to Postgres (for example with `kubectl port-forward`) and to the S3 endpoint.
  `kaiju` warns when a remote database is reached without `sslmode=require` or `verify-full`.
- Child tools get a minimal environment (`PATH`, `HOME`, locale and libpq's `PG*` settings). S3
  credentials and the backup key are never passed to them.

### Roles

| Command         | Connects as                                                          | Why                                                                                                         |
| --------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `kaiju backup`  | a **backup role**: `BYPASSRLS` + `pg_read_all_data` (or a superuser) | every team table forces RLS, so any other role would silently miss team rows; the backup refuses such roles |
| `kaiju restore` | the **owner role** (the chart's `migrate-url`)                       | it owns every table, so it can lift `FORCE ROW LEVEL SECURITY` for itself inside the restore transaction    |

The app role is never used. Create a dedicated backup user once, as a superuser. Put its password
in a Kubernetes Secret or your secret store, not in shell history: the `\password` prompt below
avoids typing it on a command line.

```bash
kubectl -n kaiju exec -it kaiju-pg-1 -c postgres -- psql -d kobe   # CloudNativePG primary
```

```sql
CREATE ROLE kobe_backup LOGIN NOSUPERUSER BYPASSRLS IN ROLE pg_read_all_data;
\password kobe_backup
```

CloudNativePG leaves unmanaged roles alone. With external Postgres, run the same statements as
your administrator.

Do not give this role a `statement_timeout` or `idle_in_transaction_session_timeout` default (the
app role has them, KOBE-732): `kaiju backup` holds its snapshot transaction open, idle, while
`pg_dump` reads, and turns both off for its own sessions. Its S3 listing gives up on a store that
does not connect within 5 s or stays silent for 60 s.

## Back up

```bash
kubectl -n kaiju port-forward svc/kaiju-pg-rw 5432:5432 &   # CloudNativePG; or reach your Postgres

export KAIJU_BACKUP_KEY_FILE=/secure/kaiju-backup.key
export KAIJU_BACKUP_DATABASE_URL="postgres://kobe_backup:$(cat /secure/kaiju-backup-db-password)@localhost:5432/kobe"
export KAIJU_S3_ENDPOINT=https://s3.example.com KAIJU_S3_BUCKET=kaiju KAIJU_S3_REGION=us-east-1
export KAIJU_S3_ACCESS_KEY_ID=... KAIJU_S3_SECRET_ACCESS_KEY=...   # read-only (List) is enough

kaiju backup --out /backups/kaiju-$(date -u +%Y%m%dT%H%M%SZ)
```

`KAIJU_S3_FORCE_PATH_STYLE` defaults to `true`; set it to `false` for virtual-hosted-style
addressing. Set `KAIJU_S3_PREFIX` when Kaiju keeps its objects under a prefix in the bucket (use the server's value).

The directory must not exist yet. The backup is written to `<dir>.partial` and renamed when it
is complete, so a directory without `.partial` holds a finished backup.

`kaiju backup` prints the backup's **manifest fingerprint** (sha256 of `manifest.json`) and its
creation time. Record both outside the backup storage, for example in your runbook or ticket.
`kaiju restore` prints the same two values before it loads anything, so you can confirm you are
restoring the backup you meant to. The signature proves a backup is genuine. It cannot tell you
whether someone with write access to the backup store swapped in an older genuine backup; the
recorded fingerprint can.

## Restore onto a fresh cluster

A restore goes into a **freshly installed Kaiju of the same version** (same migrations). It refuses
a target whose applied migrations differ or that already has data, and it never deletes anything
except rows every new site has before anyone signs up, which the backup's rows replace in the same
transaction:

- rows a migration seeds (the egress presets in `egress_domains` and the others listed in
  `packages/cli/src/seeded.ts`);
- rows the server writes when it starts (`packages/db/src/startup-seeds.ts`): the gallery agents
  (not those a site admin customized, KOBE-494) with their published versions and the system's audit events for seeding them, and where the
  retention pass, the audit PII sweep and SIEM forwarding stand (`site_settings`), and the chart's
  branding defaults (`branding.*`, KOBE-503) with the system's audit events for them, and the
  single sign-on providers the chart declares (`auth.sso.providers`, `managed_by = 'helm'`,
  KOBE-626) with the system's audit events for them. The started
  site's own audit events go with them: the restored audit chain is the backup's, continued by
  the restore's event, which records the replaced chain's head and size
  (`replacedAuditHeadSeq`, `replacedAuditHeadHash`, `replacedAuditRows`). Audit anchors the
  freshly installed server logged before the restore name that replaced head: they are superseded
  by the restore event, not a sign of tampering.

Any other row (a user, a personal agent, a person's audit event, a setting) is real data, and the
restore refuses the target. A branding setting counts as real data once a person has changed it
(their `site.branding.updated` event exists), even after a reset re-seeded the chart's value: a
target someone has already configured is not a fresh install.

1. Recreate every Secret of the [Secrets](#secrets) table from your secret store, each under a
   new name so that Helm does not have to adopt it (the values must be the backed-up ones). From
   the JSON exports above, for example:

   ```bash
   for s in auth envelope-key model-keys egress-headers sandbox-session-keys mcp-proxy-internal egress-proxy-internal model-gateway-internal scheduler-internal; do
     jq --arg n "kaiju-$s-restored" 'del(.metadata) | .metadata.name = $n' "/secure/kaiju-$s.json" \
       | kubectl -n kaiju apply -f -
   done
   ```

   A `sandbox-session-keys` backup taken before KOBE-521 has no `trace-span` entry, and the model
   gateway of a release with KOBE-521 does not start without one (`CreateContainerConfigError`).
   Before installing or upgrading to such a release, add a fresh one (at least 32 bytes; only
   span-id linkage across the change is lost):
   `kubectl -n kaiju patch secret kaiju-sandbox-session-keys-restored --type merge -p "{\"stringData\":{\"trace-span\":\"$(openssl rand -base64 36)\"}}"`.

2. Install the Kaiju version the backup was taken with (see [install.md](install.md)), and:
   - point each values key of the [Secrets](#secrets) table at its restored Secret (and
     `postgres.cnpg.existingAppSecret` with CNPG):

     ```bash
     --set auth.existingSecret=kaiju-auth-restored \
     --set envelope.keySecret=kaiju-envelope-key-restored \
     --set bifrost.keysSecret=kaiju-model-keys-restored \
     --set egressProxy.headerSecret=kaiju-egress-headers-restored \
     --set sandbox.sessionKeysSecret=kaiju-sandbox-session-keys-restored \
     --set sandbox.sessionVerifyKeysConfigMap=kaiju-sandbox-session-verify-keys-restored \
     --set mcpProxy.internalKeySecret=kaiju-mcp-proxy-internal-restored \
     --set egressProxy.git.internalKeySecret=kaiju-egress-proxy-internal-restored \
     --set telemetry.gatewayInternalKeySecret=kaiju-model-gateway-internal-restored \
     --set telemetry.schedulerInternalKeySecret=kaiju-scheduler-internal-restored
     ```

     The session tokens' public keys (KOBE-513) are a ConfigMap made from the restored session
     keys Secret's `<audience>.pub` entries, one key per audience:

     ```bash
     args=()
     for a in sandbox-wire model-gateway mcp-proxy egress-proxy; do
       args+=(--from-literal="$a=$(jq -r --arg k "$a.pub" '.data[$k] | @base64d' \
         /secure/kaiju-sandbox-session-keys.json)")
     done
     kubectl -n kaiju create configmap kaiju-sandbox-session-verify-keys-restored "${args[@]}"
     ```

   - use the same S3 bucket, or one that holds a copy of its objects;
   - use the same public URL, because passkeys are bound to it.

   Don't run first-run setup: a restore refuses a database that already has users.

3. Stop the writers: `kubectl -n kaiju scale deploy/kaiju-server deploy/kaiju-scheduler --replicas=0`.
4. Restore as the owner role:

   ```bash
   kubectl -n kaiju port-forward svc/kaiju-pg-rw 5432:5432 &
   # CloudNativePG owner credentials: secret kaiju-pg-app (username, password)
   export KAIJU_BACKUP_KEY_FILE=/secure/kaiju-backup.key
   export KAIJU_DB_MIGRATE_URL="postgres://kobe_owner:$(kubectl -n kaiju get secret kaiju-pg-app -o jsonpath='{.data.password}' | base64 -d)@localhost:5432/kobe"
   export KAIJU_S3_ENDPOINT=... KAIJU_S3_BUCKET=... KAIJU_S3_ACCESS_KEY_ID=... KAIJU_S3_SECRET_ACCESS_KEY=...
   export KAIJU_TMPDIR=/dev/shm          # memory-backed; the decrypted dump never touches disk
   kaiju restore --from /backups/kaiju-20261002T120000Z
   ```

   Before the load starts, check that the printed fingerprint and creation time match the
   values you recorded when the backup was taken.

5. **Pause every deleting job if the backup is older than the bucket or the cluster.** Set
   `retention.paused: true` in your values (chart env `KAIJU_RETENTION_PAUSED=true`, on the server
   and the scheduler) before you scale back up. The restored database knows nothing of what
   happened after the backup: objects written since (fork-copied entry bodies, staging objects,
   uploads, workspace blobs), members re-added since, volumes created since. Three jobs judge
   things from rows and would delete live data from that stale view, so the flag stops all three:

   | Job                                               | Why it must not run on a stale restore                                                                                      |
   | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
   | Nightly retention pass (purges, sweeps, uploads)  | The orphan sweep deletes objects no restored row references once they are 24 h old                                          |
   | Offboarding sweep and purge                       | A member re-added since the backup looks long departed; their live volume and workspace copy would be deleted after 30 days |
   | Workspace garbage collection (timed and on quota) | Blobs the restored rows do not reference look unused and are deleted                                                        |

   Leave the flag on until you have reconciled the bucket and the cluster with the restored
   database: list the bucket and compare it with the backup's object listing (objects the listing
   lacks were written after the backup), check the sandbox volumes against `sandboxes`, decide for
   anything newer whether to keep it (copy it aside or re-create the rows) or delete it yourself,
   then set `retention.paused: false` and `helm upgrade`. While paused, Trash and retention
   windows stand still, departed members' volumes are kept, and no workspace space is reclaimed.
   Site admins see a banner on the retention page (`paused: true` in
   `GET /v1/site/retention`), and the server logs `retention is paused` at start. A restore
   from a backup taken just before an outage, with no writes since, needs no pause.

   Timers that do not need the pause, because they act on a row's own age or on ephemeral state
   and never judge references: audit IP/user-agent erasure (by event age), break-glass and
   approval expiry, sandbox command and rate-limit cleanup, idle hibernation (keeps the volume),
   budget and model-gateway syncs, connector drift probes (they disable tools, never delete).

6. Scale back up, either with `helm upgrade` using the same values or with
   `kubectl scale ... --replicas=<n>`. Users have to sign in again; enrolled passkeys and TOTP
   keep working.
7. Smoke check: the sign-in page shows the backed-up site name, and the logo is served after
   restore (`curl -sI <public URL>/v1/site/branding/assets/logo` answers 200 when the site had one).

How restore works:

1. Authenticates and decrypts the backup (see [Encryption](#encryption-and-the-backup-key)).
2. Checks the target: the connected role owns every table, the applied migrations equal the
   backup's, and the table sets match.
3. Compares the bucket with the backup's object listing (see [Object storage](#object-storage)).
4. Streams `pg_restore --data-only` into **one `psql` transaction**. That transaction:
   - takes the migration lock and locks every table;
   - lifts `FORCE ROW LEVEL SECURITY` for the owner only (the app role stays bound by RLS);
   - disables user triggers (e.g. the `seq`-assigning triggers on `thread_entries` and
     `run_events`, so the backed-up `seq` values are kept) and defers foreign keys;
   - re-checks the migrations and that the target holds no data but the seeded rows above, then
     deletes those;
   - loads the data and verifies every table's row count against the manifest;
   - marks every awake sandbox (`sandboxes.state = 'running'`) `hibernated`: none of them exists
     where the backup lands, so each member's next turn shows "Waking your workspace…" while a new
     sandbox starts, and Pi's session is rebuilt from Postgres (KOBE-426);
   - restores the triggers and FORCE RLS;
   - verifies the restored audit hash chain, that it ends at the head the signed manifest
     recorded and, with `--expect-audit-head <seq>:<hash>`, that it contains a head you recorded
     earlier; any break rolls everything back;
   - records `platform.restore.completed` (with `--operator`, default the OS user) so the chain
     continues ([audit-log.md](audit-log.md#operations)), and commits. The CLI prints the new
     audit head: record it outside the cluster.

   Any error rolls everything back, and so does the CLI dying.

5. Error output names Kaiju's own checks in full. Any other server error appears only as its
   SQLSTATE, because Postgres messages and DETAIL/CONTEXT lines can quote row data. Look up the
   full error in the Postgres server log.

### Limits

- Only same-version restores are supported. To move a backup to a newer Kaiju, restore it on its
  own version and then run `helm upgrade`, which runs the migrations as usual.
  For example, a backup taken before KOBE-256 (migration `0091_site_rename`) names the old
  `install_*` tables: a site on a newer release refuses it ("schema does not match the backup")
  before loading anything. Restore it on its own release with that release's `kaiju restore`, then
  upgrade: the migration renames the tables in place with their rows.
- Foreign keys: inside the transaction, every non-deferrable foreign key is made `DEFERRABLE
INITIALLY DEFERRED` (the owner may do this), so FK cycles such as `threads.leaf_entry_id` ⇄
  `thread_entries` load in any order. All keys are checked before the commit and then made
  immediate again; a violation rolls everything back.
- Sequence positions (`setval`) are not transactional. After a failed restore, the target's
  sequences may already have moved forward. This is harmless (ids skip), but the target is not
  byte-identical to a new site.
- Each backup is a full copy, and there is no point-in-time recovery. For that, use
  CloudNativePG's own backups (`postgres.cnpg.backup`, passed to the Cluster; see
  [install.md, Bundled Postgres](install.md#bundled-postgres-cloudnativepg)) or your managed
  Postgres in addition.
