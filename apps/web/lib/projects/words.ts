/**
 * The words that depend on what a project is and how it is saved (KOBE-1203, KOBE-1204, UI6): one
 * change of its files is a version where changes are saved directly and a commit where they are
 * reviewed, and a shared folder is not called a project.
 */
import type { ApiResult } from "../api/client";
import { wordedFolder } from "../folders/api";
import { worded, type Project } from "./api";
import { savesDirectly } from "./workspace";

type Kind = Pick<Project, "kind">;

export const isFolder = (project: Kind): boolean => project.kind === "folder";

/** "project" or "folder", in running text. */
export const nounOf = (project: Kind): "project" | "folder" =>
  isFolder(project) ? "folder" : "project";

/** What one change of its files is called. */
export const changeOf = (project: Pick<Project, "kind" | "saveMode">): "commit" | "version" =>
  savesDirectly(project) ? "version" : "commit";

/** The same as a heading or label. */
export const changeLabel = (project: Pick<Project, "kind" | "saveMode">): "Commit" | "Version" =>
  savesDirectly(project) ? "Version" : "Commit";

/** The result with its error worded for the kind. */
export const wordedFor = <T>(project: Kind, res: ApiResult<T>): ApiResult<T> =>
  isFolder(project) ? wordedFolder(res) : worded(res);
