---
title: System health
summary: The Site console's System health page (Owner and Admins) — overall status, the Compute, Storage, Database, Services and Security cards, every check with its Warning and Problem rules and what to do, Unknown and Not configured, the 24-hour strip, Refresh, the System health problems card and the admin tool.
section: Site admin
order: 4
audience: admin
---

**Site console → System → System health** (`/admin/site/health`) shows the health of the whole
site on one page. Only the **Owner** and **Admins** see it, its card on the console home and
the **System health** tile; for everyone else it does not exist.

## The page

- **Overall** at the top: the worst status of all checks, with **Checked … ago** and a
  **Refresh** button.
- **Five cards**: **Compute** (nodes, Kaiju's services, sandboxes), **Storage**, **Database**,
  **Services** (models, proxies, mail, scheduler, background jobs, monitoring) and **Security**
  (isolation, certificates, audit, sign-in). Each card shows its status, the line of its worst
  check and when it was last checked. Select a card to jump to its checks.
- **The checklist**: one table per card. Problems come first, then warnings, unknown and OK;
  **Not configured** rows come last in grey. Each row shows the status, the check, what it found
  (and the measured value), the **threshold** in force, the **last 24 hours** and where to fix it:
  **Open the page** (the console page that fixes it, when there is one) and **Guide** (this page,
  at the check).
- **Last 24 hours**: 96 small cells of 15 minutes each, oldest on the left, coloured with the
  worst status in that quarter hour, so a check that keeps flapping stands out. Screen readers
  read how many quarters had each status. History is kept for 30 days.
- **Details: nodes and services** (under Compute): a table per node (ready, pressure, Kaiju's share of CPU and memory
  requests, root disk use when Prometheus reports it) and per Kaiju service (ready of desired,
  restarts since its pods started, image tag).

Every status is a word and an icon, never colour alone: **OK**, **Warning**, **Problem**,
**Unknown** and **Not configured**.

The page reloads its results every 30 seconds while the tab is visible. Viewing it runs no check:
one server replica runs the checks for the whole site, fast ones every minute and slow ones
(object storage, evictions, mail, backups, database size, workspace sync, certificate, sign-in)
every 10 minutes.

## Refresh

**Refresh** runs every fast check again at once (slow ones only if their last result is at least
two minutes old). It can run once every 30 seconds for the whole Site: a second press inside that
time, by you or another admin, shows the latest results and says **Checked less than 30 s ago**.
Only a press that runs the checks starts those 30 seconds: if a scheduled pass is running at that
moment, the press shows the latest results and you can press again straight away.

## Unknown and Not configured

- **Unknown** means Kaiju could not check: the row says why, from a fixed list, for example
  "Not visible to Kaiju" (no Kubernetes access), "Kaiju has no permission to list …", "Prometheus
  not reachable", "Couldn't check" (the check failed or took too long) or "Not checked recently"
  (no replica has run the checks lately). Unknown counts above OK and below Warning. A row never
  shows a raw error, an address or a URL; the server log has the details.
- A row that reads every Workspace's namespace (sandbox pods, warm pools, workspace volumes,
  evictions, Kaiju's share of node capacity) still answers when some namespaces cannot be read,
  for example one being deleted: it judges the others and ends with "(2 Workspaces not read)".
  If the same Workspace stays unread for over 10 minutes and is not being deleted, an OK row
  turns Warning and names it ("…; ws-a for over 10 minutes"). It is Unknown only when none could
  be read.
- **Not configured** means the check is for something this site has not set up (no Prometheus
  URL, no mail server, no object storage, an external Postgres, the Longhorn check off). The row
  gives the reason, shows no threshold, and never counts toward the overall or a card's status.

## Thresholds

Each row shows the threshold in force, for example "Problem: 90 % of max_connections in use;
warning: 75 %". The defaults below can be changed only in the Helm values
(`systemHealth.thresholds.<check>.<key>`, see the install guide's System health section); there is
no setting in the console.

## Notifications

When a check is a **Problem**, the Site console home shows a **System health problems** card under
**Needs your attention** with the number of problem rows and how long the oldest has been one; it
opens this page. No email is sent. The card disappears when the problems clear.

## From a conversation

With **Docs and admin tools** on, an agent can read the page for a site admin with
`site_system_health`: the overall status and each check's id, card, status, label, value and
check time. It counts as an admin read. There is no Refresh tool.

## The checks

### Compute

#### Nodes

Shown as **Nodes**. Problem: a node not ready, or low on disk (disk pressure). Warning: a node
under memory or process pressure, or cordoned. What to do: drain and repair the node, or uncordon
it when the work is done.

#### Deployments

Shown as **Kaiju services**: every Kaiju Deployment (server, web, scheduler, model gateway, proxies,
embeddings). Problem: a service with no replica available. Warning: below its desired replicas.
What to do: read the Deployment's events and its pods' logs (`kubectl describe deployment`).

#### Node allocation

Shown as **Node capacity (Kaiju's share)**. Problem: Kaiju's own pods request 95 % of a node's CPU
or memory; Warning: 85 %. Other applications' pods are not counted (Kaiju is not allowed to list
them). What to do: add a node, or lower Workspace sandbox sizes on the **Teams** page.

#### Restarts

Shown as **Service restarts**. Problem: a Kaiju pod in CrashLoopBackOff. Warning: one pod restarted
3 times in an hour. What to do: read the pod's previous log (`kubectl logs --previous`).

#### Versions

Shown as **Service versions**. Warning: Kaiju's services run more than one image tag for over 15
minutes (a stuck rollout). What to do: finish or roll back the upgrade.

Which build is running: the guide (**Docs**) shows it beside its title and the **What's new**
dialog in its title, as the build number (`MMDDYY-n`: month, day, two-digit year, then that day's
build count from 0, e.g. `121226-0`), the commit and the build time. Prometheus has the same in
`kaiju_build_info`'s `build_number` label (`none` when the image was built without one).

#### Isolation

Shown as **Sandbox isolation**. Problem: no gVisor or Kata RuntimeClass, so agents are disabled.
What to do: see the **Isolation** page.

#### Node images

Shown as **Images on nodes**. Warning: the sandbox or server image is missing on a ready node.
What to do: import the image on that node (see the install guide).

#### Sandbox pods

Shown as **Sandbox pods**. Problem: 5 sandbox pods failed or stuck, or one Pending for over an hour.
Warning: one failed, evicted or Pending for over 10 minutes. What to do: open the Workspace's
sessions from the **Teams** page.

#### Sandbox wakes

Shown as **Sandbox wakes**. Problem: 5 conversations in the last hour failed because their sandbox
pod had ended; Warning: 1. What to do: see [Troubleshooting](../reference/troubleshooting.md).

#### Warm pool

Shown as **Warm pools**. Problem: a Workspace's warm pool with no ready sandbox for 10 minutes.
Warning: below its desired size for 10 minutes. What to do: check node capacity.

### Storage

#### Node disk

Shown as **Node disks**, from Prometheus. Problem: a node's root disk 90 % full; Warning: 80 %.
Without Prometheus the row is Not configured, but still turns Problem when a node reports disk
pressure. What to do: prune unused images, or grow the disk.

#### Workspace volumes

Shown as **Workspace volumes**, from Prometheus. Problem: a workspace volume 95 % full; Warning:
85 %, or a volume Pending for over 10 minutes. What to do: grow the volume, or ask the Workspace to
clean up.

#### Volume loss

Shown as **Lost workspace volumes**. Problem: a workspace volume lost with its node. Warning: a
volume's node is not answering. What to do: see the install guide's workspace storage section.

#### Longhorn

Shown as **Longhorn volumes**, only with `systemHealth.longhorn.enabled`. Problem: a volume
faulted; Warning: degraded. What to do: open the Longhorn UI.

#### Object store

Shown as **Object storage**, every 10 minutes: Kaiju writes a small empty probe object, reads it
back and deletes it, at `<prefix>kaiju-health/<server pod>` (one key per server, reused). The
delete runs even when the read back fails, so no probe object is left behind. It uses
object calls only, so a key limited to the bucket's objects (no ListBucket) passes as long as
workspace sync works. Problem: the probe fails (the row names the step: writing, reading or
deleting); Warning: slower than 5 s. What to do: check the S3 credentials and endpoint in the Helm
values. On a bucket with versioning, each probe leaves an old version and a delete marker of that
one key; add a lifecycle rule that expires noncurrent versions under `kaiju-health/`.

#### Sandbox evictions

Shown as **Sandbox evictions**. Problem: 10 sandbox pods evicted in 24 hours; Warning: 1. What to
do: raise the sandbox temporary storage limits in the chart values.

### Database

#### Postgres

Shown as **Postgres**. Problem: not reachable. Warning: slower than one second to answer.

#### PG connections

Shown as **Database connections**. Problem: 90 % of `max_connections` in use; Warning: 75 %. What
to do: raise `max_connections` or lower the pool sizes (install guide: Postgres connections).

#### PG size

Shown as **Database size**. Warning: grew more than 20 % in 7 days; never a Problem on its own.
What to do: check the **Retention** settings.

#### PG disk

Shown as **Database disk**: how full the database's volume is, from Prometheus (kubelet volume
stats). Problem: 85 % full; Warning: 75 %. Postgres stops accepting writes when its volume fills,
and needs room for write-ahead log bursts and vacuum, so it warns earlier than the workspace
volumes. It reads the bundled CloudNativePG cluster's volumes on its own; for a Postgres you run in
the cluster yourself, name its volume in the Helm values (`systemHealth.postgresVolume`). Not
configured without Prometheus, or for a Postgres outside the cluster (watch its disk where it
runs). What to do: grow the volume (install guide: Postgres sizing), or lower **Retention**.

#### PG long tx

Shown as **Long transactions**. Problem: a transaction open for over 30 minutes; Warning: over 5
minutes. Needs the `pg_read_all_stats` role, which Kaiju's database role does not have (its
migrations refuse any role membership), so this row shows Unknown; see the install guide.

#### Migrations

Shown as **Migrations**. Problem: the database schema is behind the server version. Warning: ahead
(after a rollback). What to do: run the migrate Job.

#### PG replication

Shown as **Database replicas**, bundled Postgres (CloudNativePG) only. Problem: no replica ready
when more than one instance is set; Warning: fewer ready than set.

#### Backup age

Shown as **Database backups**, bundled Postgres only. Problem: the last backup failed or none
completed in 72 hours; Warning: none in 26 hours. What to do: see **Backup and restore**.

#### Audit chain

Shown as **Audit chain**. Problem: the audit log's hash chain was altered. Warning: not verified
in 48 hours. What to do: see the **Audit** page's integrity check.

### Services

#### Model providers

Shown as **Model providers**. Problem: half the last hour's model calls failed, or the model
gateway cannot apply provider settings. Warning: 10 % failed (at least 5 calls), or settings not
applied for 10 minutes. What to do: check the providers on the **Models** page.

#### Site budget

Shown as **Site budget**. Problem: past 100 % of a Site budget; Warning: past its 80 % warning.
What to do: see **Usage and spend**.

#### Connectors

Shown as **Connectors**. Problem: a connector failing its check for over an hour; Warning: any
failing. What to do: see the **Connectors** page.

#### Egress proxy

Shown as **Egress proxy**. Problem: no answer to its health check within 2 s. What to do: read the
Deployment's events.

#### MCP proxy

Shown as **MCP proxy**. Problem: no answer to its health check within 2 s. What to do: read the
Deployment's events.

#### Embeddings

Shown as **Embeddings**, when an embedding model is set. Warning: a failed embedding call in the
last hour. What to do: check the embedding model on the **Memory** page.

#### Mail

Shown as **Mail**. Problem: the last 5 sends failed; Warning: a failure in the last hour. Not
configured without SMTP. What to do: check the SMTP chart values.

#### Audit forwarding

Shown as **Audit forwarding**, when configured. Problem: exports failing or nothing delivered for
2 hours; Warning: 15 minutes. What to do: see the **Audit forwarding** page.

#### Scheduler

Shown as **Scheduler**. Problem: a due schedule not started for 30 minutes; Warning: 5 minutes.
What to do: check the scheduler Deployment.

#### Workspace sync

Shown as **Workspace sync**. Problem: an upload pending for 2 hours; Warning: 15 minutes.

#### Background jobs

Shown as **Background jobs** (retention sweeps, team reconcile, connector refresh, PII sweeper,
audit anchor and forwarder, usage roll-ups). Problem: a job with no success in 3 times its
interval, or 3 failures in a row; Warning: no success in twice its interval. What to do: search the
server log for the job's name.

#### Team reconcile

Shown as **Workspace namespaces**. Problem: a Workspace namespace failed to reconcile. Warning: the
last reconcile failed and none has run since. The server log names the namespaces.

#### Metrics scrape

Shown as **Metrics scraping**, from Prometheus. Warning: a Kaiju scrape target is down. What to do:
see [Monitoring with Prometheus](metrics.md).

### Security

#### Clock skew

Shown as **Node clocks**, from Prometheus. Problem: a node's clock off by more than 5 s; Warning:
0.5 s. What to do: check the nodes' time sync (NTP).

#### TLS expiry

Shown as **TLS certificate** for the public address. Problem: invalid or under 7 days left;
Warning: under 21 days. What to do: renew it (cert-manager or your certificate's owner).

#### Break glass

Shown as **Break-glass access**. Warning: any break-glass grant open (information, never a
Problem). See the **Break-glass** page.

#### SSO

Shown as **Single sign-on**. For now the row says Not configured ("Single sign-on check not
available yet"); once the check ships: Problem when the identity provider's discovery fails,
Warning with no SCIM sync in 24 hours. See the **Single sign-on** page.
