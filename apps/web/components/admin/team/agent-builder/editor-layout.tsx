"use client";

import { createContext, useContext } from "react";

/**
 * How wide the shared agent editor renders (KOBE-1031, spec AB-12): `full` on the Agents page,
 * the team console and the site console's gallery editor; `column` beside a chat, in the artifact
 * column. Same sections and fields either way; only the field grid changes.
 */
export type EditorWidth = "full" | "column";

export const EditorWidthContext = createContext<EditorWidth>("full");

/** The section's field grid and the class a wide field spans both columns with (full only). */
export function useFieldGrid(): { readonly grid: string; readonly wide: string } {
  const width = useContext(EditorWidthContext);
  return width === "full"
    ? { grid: "my-4 grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2", wide: "md:col-span-2" }
    : { grid: "my-4 grid grid-cols-[minmax(0,1fr)] gap-4", wide: "" };
}
