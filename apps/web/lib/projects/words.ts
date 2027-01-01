/**
 * A shared folder (KOBE-1204, UI6) reuses the project page's parts; its words differ: it has
 * versions, not commits, and is not called a project.
 */
import type { ApiResult } from "../api/client";
import { wordedFolder } from "../folders/api";
import { worded, type Project } from "./api";

type Kind = Pick<Project, "kind">;

export const isFolder = (project: Kind): boolean => project.kind === "folder";

/** "project" or "folder", in running text. */
export const nounOf = (project: Kind): "project" | "folder" =>
  isFolder(project) ? "folder" : "project";

/** What one change of its files is called. */
export const changeOf = (project: Kind): "commit" | "version" =>
  isFolder(project) ? "version" : "commit";

/** The result with its error worded for the kind. */
export const wordedFor = <T>(project: Kind, res: ApiResult<T>): ApiResult<T> =>
  isFolder(project) ? wordedFolder(res) : worded(res);
