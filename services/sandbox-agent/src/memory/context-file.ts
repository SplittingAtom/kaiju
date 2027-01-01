import { readFile } from "node:fs/promises";
import { writeFileAtomic } from "../atomic-file.js";
import type { SemanticSection } from "./semantic-context.js";

/**
 * The per-run memory file (KOBE-157): `<runtimeDir>/memory-context.json`, agent-owned like the model
 * file (0600, or 0640 under a Pi identity), rewritten atomically before every prompt. The kaiju-tools
 * extension reads it (kaiju-tools/memory-hooks.ts), so a changed memory index is not a changed
 * launch and never restarts Pi. `verify` is the tripwire: it must still be what the agent wrote.
 */
export const MEMORY_FILE_NAME = "memory-context.json";
export const MEMORY_FILE_ENV = "KAIJU_MEMORY_FILE";

export interface MemoryFileContent {
  readonly tools: boolean;
  /** The Notes section (KOBE-157); empty with Notes off. */
  readonly text: string;
  /**
   * What Kaiju knows, stable part (KOBE-383: title, preamble, Policy, pinned items): first in the
   * run's additions, with or without Notes. Absent when the run has no semantic memory.
   */
  readonly known?: string;
  /** The per-message picks and the overflow line (KOBE-383): after the project instructions. */
  readonly picks?: string;
  /** The held picks of `stable_plus_delta` (KOBE-658): in the system prompt, after the project. */
  readonly held?: string;
  /**
   * Where kaiju-tools puts `picks` (KOBE-658): in the system prompt (`system`, also absent), or
   * before the newest user message, earlier messages keeping theirs (`message_keep`) or not
   * (`message_strip`).
   */
  readonly picksPlacement?: PicksPlacement;
  /** The context viewer's sections of `known` / `picks` (agent memory only, not in the file). */
  readonly knownSections?: readonly SemanticSection[];
  /** The same for `project`, when the run has shared folders (KOBE-1208). */
  readonly projectSections?: readonly SemanticSection[];
  readonly heldSections?: readonly SemanticSection[];
  readonly picksSections?: readonly SemanticSection[];
  /** Project instructions (KOBE-245), then the shared folders (KOBE-1208); empty without either. */
  readonly project: string;
  /** The viewed-file section (KOBE-462); empty when the run has none. */
  readonly viewing?: string;
  /** Sync conflicts told at the run's start (KOBE-492): in its system prompt; empty without. */
  readonly conflicts?: string;
  /** Sync conflicts told mid-run (KOBE-492): a custom message before each later model call. */
  readonly conflictsLive?: string;
  /** The viewer may edit the run's project (KOBE-580): kaiju-tools lists `commit_project`. */
  readonly projectWrite?: boolean;
  /** The run has a place to save shared files to (KOBE-1211): the shared file tools are listed. */
  readonly sharedFilesWrite?: boolean;
  /**
   * The notes the thread's earlier messages were sent with (KOBE-662), `[user message timestamp,
   * text]`, oldest first: kept by the agent, since the server restarts Pi for every message.
   */
  readonly picksNotes?: readonly (readonly [number, string])[];
}

export type PicksPlacement = "system" | "message_keep" | "message_strip";

/** The file's JSON (what kaiju-tools/memory-hooks.ts `readMemoryRunFile` parses). */
export function memoryFileJson(content: MemoryFileContent): string {
  return JSON.stringify({
    tools: content.tools,
    text: content.text,
    known: content.known ?? "",
    picks: content.picks ?? "",
    held: content.held ?? "",
    picks_placement: content.picksPlacement ?? "system",
    project: content.project,
    viewing: content.viewing ?? "",
    conflicts: content.conflicts ?? "",
    conflicts_live: content.conflictsLive ?? "",
    project_write: content.projectWrite === true,
    shared_files_write: content.sharedFilesWrite === true,
    picks_notes: content.picksNotes ?? [],
  });
}

export const isMemoryTemp = (name: string): boolean =>
  name.startsWith(`${MEMORY_FILE_NAME}.`) && name.endsWith(".tmp");

export class MemoryContextFile {
  readonly path: string;
  readonly #mode: number;
  #writtenText: string | undefined;
  #written: MemoryFileContent | undefined;
  #chain: Promise<unknown> = Promise.resolve();

  constructor(path: string, mode = 0o600) {
    this.path = path;
    this.#mode = mode;
  }

  write(content: MemoryFileContent): Promise<void> {
    const text = memoryFileJson(content);
    const next = this.#chain.then(async () => {
      await writeFileAtomic(this.path, text, this.#mode);
      this.#writtenText = text;
      this.#written = content;
    });
    this.#chain = next.catch(() => undefined);
    return next;
  }

  /** What the agent last wrote (the context viewer splits the prompt by it, KOBE-470). */
  get written(): MemoryFileContent | undefined {
    return this.#written;
  }

  /** The tripwire, queued with the writes (KOBE-607: a mid-run rewrite is no false tamper). */
  verify(): Promise<boolean> {
    const result = this.#chain.then(async () => {
      if (this.#writtenText === undefined) return false;
      try {
        return (await readFile(this.path, "utf8")) === this.#writtenText;
      } catch {
        return false;
      }
    });
    this.#chain = result.catch(() => undefined);
    return result;
  }
}
