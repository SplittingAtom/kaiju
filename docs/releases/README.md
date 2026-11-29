# Release notes

Kobe was renamed Kaiju in the release after v1.4 (spec `docs/specs/rename-kaiju.md`); the release
notes before it keep the name they were written under.

Operators upgrading across the rename: log `service` fields and Postgres `application_name`s
changed from `kobe-*` to `kaiju-*` and the operator CLI is `kaiju`; environment variables are
`KAIJU_*`, with the old `KOBE_*` names accepted for one more release (a startup warning names
any still in use; [the mapping](../install.md#environment-variable-names-kaiju_)). HTTP headers
are `X-Kaiju-*` (the server still accepts `X-Kobe-Team` from API clients for one release), and
span, attribute and `service.name` values and the audit forwarding's syslog and OTLP names start
with `kaiju` instead of `kobe`: update SIEM rules, saved queries and dashboards. Browser cookies
and storage keys were renamed, so each browser forgets its per-browser choices (theme, last
Workspace and conversation, panel layout, dismissed notices) once; sessions are kept. The Helm
chart is `charts/kaiju` and the images are `ghcr.io/splittingatom/kaiju-*`: upgrade an existing
release in place with `helm upgrade <release> charts/kaiju` and unchanged values. See
[Upgrade notes](../install.md#upgrade-notes).

Not yet released, **Workspace deletion** (spec `docs/specs/delete-workspace.md`, KOBE-788..797):
site admins can delete a Workspace from Site console › Teams under the Site setting **Workspace
deletion approval** (two site admins by default, or the Site owner only). An approved deletion
makes the Workspace read-only for 30 days, during which members export their data and any site
admin can cancel; then a server job deletes its rows, its files in object storage and its
Kubernetes namespace, and keeps a record (tombstone) with totals. Members' accounts stay active,
the audit log keeps every event, and backups and versioned bucket copies keep the data until they
age out. A legal hold stops it and keeps what is left. Operators: the server may now delete team
namespaces and the scheduler runs under its own ServiceAccount (upgrade the chart and the server
together), migrations (`0265` to `0269` when these notes were written) add the state columns, guards and notices, new metrics and a dashboard row, and
`kaiju workspace deletion-status` / `deletion-resume` follow and resume a deletion. See the guide's
[Deleting a workspace](../guide/admin/site-admin.md#deleting-a-workspace), the install guide's
[Workspace deletion](../install.md#workspace-deletion) and [Upgrade notes](../install.md#upgrade-notes),
and [Backup and restore](../backup-restore.md#a-deleted-workspace-in-backups).

- [v1.5: Kobe is now Kaiju](v1.5.md)
- [v1.4: Git organizations](v1.4.md)
- [v1.3: Semantic Memory](v1.3.md)
