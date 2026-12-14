# KOBE-996: Archive, Unarchive, Rename a team skill; Replace with the Catalog version

- **Status:** in review (PR #942)
- **Branch / worktree:** `kobe-996` in `../Kaiju-wt996`
- **Depends on:** none

## Plan

- Server `skills/team-skill-lifecycle.ts` + routes `routes/team-skill-lifecycle.ts` under
  `/v1/skills/:id`: `archive`, `unarchive`, `name` (PUT), `catalog-copy` (GET),
  `replace-with-catalog`. Workspace admins only (`team.skills.review`); audited
  (`skill.team.archived|unarchived|renamed|replaced`).
- Archive and Rename free the old name: a Default-tagged Catalog skill of that name installs at
  once through the Default sync's own `addInTeam` (opt-outs and blocks still skip it).
- Replace: the newest approved Catalog version whose `source` is this team skill; archives the
  team skill and installs the Catalog skill with the same access, `latest`, in one transaction
  (an install refusal rolls the archive back).
- `name_clash` install refusals now say "Archive or Rename it first (Workspace admin, Skills,
  open the skill)".
- Web: "Archive or rename" section on the team skill page in Workspace admin (admins only), the
  Replace offer when a Catalog copy exists, an Archived badge in the skills list.

## Decisions

- Review (coordinator, 2026-12-14): Archive keeps the access mode (every reader skips archived
  skills; reach shows no offer for them), so Unarchive restores it, as Available if the On by
  default/Required cap filled meanwhile. The confirm dialogs of Archive and Rename name the Default
  Catalog skill that would take the name (`freedNameDefault` from `GET /:id/catalog-copy`), and
  the guide says agents naming the old name get it. Replace is offered for an archived skill too;
  it is hidden once the Catalog skill is installed.
- Unarchive and Rename refuse `name_clash` while a Catalog install holds the name (SK27 both ways);
  renaming to any other team skill's name (archived ones too, the unique index) is `name_taken`;
  Kaiju's reserved names are `reserved_name`.
- Rename changes `team_skills.slug` only; SKILL.md keeps its name until the next version (guide
  says so).
- Docs: `docs/guide/agents/skills.md` (Promote to the Site, new "Archive or rename a team skill");
  release note `2026-12-13-1321-archive-rename-team-skills.yaml` (admin).

## Open questions (for Chris or the coordinator)

- None.

## Evidence (acceptance criteria → test or command output)

- `services/server/src/skills/team-skill-lifecycle.db.test.ts` (5 passed): team admins only,
  name_clash message, replace (same access, latest, audited), archive + Default install +
  unarchive, rename refusals + Default install.
- `apps/web/components/admin/skill-admin-pages.test.tsx` (5 new).
