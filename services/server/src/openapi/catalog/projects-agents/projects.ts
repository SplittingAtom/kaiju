import type { CatalogArea } from "../build.js";
import { projectsDetails } from "../details/projects-agents/index.js";

export const projectsAreas: readonly CatalogArea[] = [
  {
    tag: "Projects",
    detailed: true,
    teamScoped: true,
    details: projectsDetails,
    description:
      "Projects: shared instructions, files and members. Team-scoped: send X-Kaiju-Team on changes.",
    entries: [
      [
        "get",
        "/v1/projects",
        "List the projects the member can see",
        "Shared folders are left out; `kind=folder` lists only them.",
      ],
      [
        "post",
        "/v1/projects",
        "Create a project or a shared folder",
        "Answers 201. `kind: folder` makes a shared folder: every contributor may edit it unless `edit_access` is `chosen`; it takes no instructions or default agent (422 `not_for_folders`).",
      ],
      [
        "delete",
        "/v1/projects/{id}",
        "Delete a project",
        "Answers 204. Query `confirmed_uncommitted` (absent = 0): how many working copies with uncommitted changes the caller agreed to discard; when more hold such changes now, 409 `uncommitted_work` with `uncommitted_working_copies`, to confirm again.",
      ],
      ["get", "/v1/projects/{id}", "Read one project"],
      [
        "patch",
        "/v1/projects/{id}",
        "Change a project's fields",
        "Project managers. `save_mode` and, for a shared folder, `edit_access`: switching to `direct` while working copies hold uncommitted changes is 409 `uncommitted_work` (the message names the members, `user_ids` lists them). It first asks their running sandboxes to sync and waits up to 10 seconds; while an edit may not have synced yet it is 409 `unsynced_work`, naming them the same way. A shared folder and a Repo keep their save mode (409 `save_mode_fixed`).",
      ],
      ["get", "/v1/projects/{id}/files", "List a project's files"],
      [
        "post",
        "/v1/projects/{id}/files",
        "Upload a file to a project",
        "multipart/form-data. Answers 201.",
      ],
      ["delete", "/v1/projects/{id}/files/{file_id}", "Remove a file from a project"],
      [
        "post",
        "/v1/projects/{id}/files/import",
        "Add an artifact version or workspace file to a project",
        "Answers 201 with the copied file.",
      ],
      ["get", "/v1/projects/{id}/members", "List a project's members"],
      [
        "post",
        "/v1/projects/{id}/members",
        "Add a member to a project",
        "Answers 201. Role owner or editor.",
      ],
      ["delete", "/v1/projects/{id}/members/{user_id}", "Remove a member from a project"],
      ["patch", "/v1/projects/{id}/members/{user_id}", "Change a project member's role"],
      [
        "post",
        "/v1/projects/{id}/owner",
        "Hand a project to another member",
        "Project owners and team admins.",
      ],
      [
        "get",
        "/v1/projects/no-owner",
        "List projects whose only owner left the workspace",
        "Team admins. `kind=folder` lists shared folders instead.",
      ],
      [
        "get",
        "/v1/projects/{id}/repo-conversion",
        "Read the project's latest Convert to repo attempt",
        "Every member who views the project. `conversion` null when there was none.",
      ],
      [
        "post",
        "/v1/projects/{id}/repo-conversion",
        "Convert a project to a Repo on a connected git organization",
        "The project's owner and Workspace admins; the connection at Read and write. One-way. Answers 202: the attempt runs as a job (create the repository, push the history, mark the project a Repo); read it until `completed` or `failed`. Rate limited.",
      ],
      [
        "post",
        "/v1/projects/{id}/repo-conversion/retry",
        "Retry a failed Convert to repo attempt",
        "The project's owner and Workspace admins. Resumes at the failed step; answers 202. Rate limited.",
      ],
      [
        "get",
        "/v1/projects/{id}/repo-status",
        "Where the caller's commits to a Repo go",
        "Every member who views the project; `repo` null for an ordinary project. Pull request or direct commits, whether the caller may commit, their open pull request and their sandbox's working copy (branch, ahead/behind). KOBE-767.",
      ],
      [
        "post",
        "/v1/projects/{id}/repo-conversion/abandon",
        "Abandon a failed Convert to repo attempt",
        "The project's owner and Workspace admins. The project stays an ordinary project; a repository created for the attempt stays on the host (`left_on_host`).",
      ],
      [
        "get",
        "/v1/projects/{id}/repo",
        "Read a Repo: its repository, mirror state and newest commits",
        "Every member who views the project. Opening a Repo whose mirror is older than a minute starts a refresh in the background; the answer is the mirror as it is (never waits for the host). `read_only` when the repository was archived or deleted on the host or its connection removed. 404 `not_a_repo`.",
      ],
      [
        "post",
        "/v1/projects/{id}/repo/refresh",
        "Refresh a Repo's mirror now",
        "Every member who views the project. Answers 202 with the mirror as it is; the refresh runs in the background past any back-off, within the connection's hourly read budget. Rate limited.",
      ],
      [
        "post",
        "/v1/projects/{id}/repo/relink",
        "Link a Repo to another repository",
        "Workspace admins. A repository (by name) of a connected organization, never a public one or another project's Repo; its default branch becomes the record and is mirrored at once. Rate limited.",
      ],
      [
        "post",
        "/v1/projects/{id}/repo/detach",
        "Turn a Repo back into an ordinary project",
        "Workspace admins. One commit of the mirrored files starts its Kaiju history again; the repository stays on the host. Rate limited.",
      ],
    ],
  },
];
