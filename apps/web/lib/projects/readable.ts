/**
 * Names, descriptions and messages other people wrote, as the pages may show them (KOBE-1214, Shared
 * Folders SE2): hidden and direction characters are escapes, so a text can't pass for another. The
 * API clients apply it to every answer, and no page has to remember it.
 */
import { isPlainLine } from "@kaiju/protocol";
import type { ApiResult } from "../api/client";
import { visible, visibleLine } from "../security/visible";
import type { Project } from "./api";
import type { ProjectCommit } from "./commits-api";

const LINE_BREAKS = /[\n\r\t]/;
const readableText = (text: string): string => visible(text, LINE_BREAKS);

export interface Described {
  readonly name: string;
  readonly description?: string;
}

/** `p` with its name and description to show. */
export function readable<T extends Described>(p: T): T {
  // An answer without one (nothing to show): the clients never throw over what a server sent.
  if (typeof (p as Partial<Described> | null)?.name !== "string") return p;
  const name = visibleLine(p.name);
  const description = p.description === undefined ? undefined : readableText(p.description);
  return name === p.name && description === p.description
    ? p
    : { ...p, name, ...(description === undefined ? {} : { description }) };
}

/**
 * A project or shared folder to show. Some escaped characters belong in a text (a joiner in a
 * Persian name): `toEdit` then has it as it is stored, for the form that changes it. What a new name
 * may not have stays an escape there too, where it is seen and can be taken out.
 */
export function readableProject(p: Project): Project {
  const shown = readable(p);
  if (shown === p) return p;
  const toEdit = {
    name: isPlainLine(p.name) ? p.name : shown.name,
    description: isPlainLine(p.description) ? p.description : shown.description,
  };
  return toEdit.name === shown.name && toEdit.description === shown.description
    ? shown
    : { ...shown, toEdit };
}

/** A version or commit to show; its message keeps its line breaks. */
export function readableCommit<T extends Pick<ProjectCommit, "message">>(c: T): T {
  if (typeof (c as Partial<typeof c>).message !== "string") return c;
  const message = readableText(c.message);
  return message === c.message ? c : { ...c, message };
}

/** `fn` on the data of an answer that is one. */
export async function answered<W, T>(
  call: Promise<ApiResult<W>>,
  fn: (data: W) => T,
): Promise<ApiResult<T>> {
  const res = await call;
  return res.ok ? { ...res, data: fn(res.data) } : res;
}
