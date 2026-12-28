import { readFile } from "node:fs/promises";
import { writeFileAtomic } from "../atomic-file.js";
import {
  MODEL_FILE_VERSION,
  type ModelFileModel,
  type ModelFileState,
} from "../kaiju-models/protocol.js";
import type { RunModel } from "./types.js";

/**
 * The agent's side of the model file (kaiju-models/protocol.ts): one per Pi process, in that
 * process's private runtime directory, rewritten atomically (a fresh random temp file opened `wx`
 * — no symlink or FIFO at the temp path is followed — then renamed, so Pi never reads a torn file)
 * on token rotation and run start/end. Writes are serialised so the last state asked for is the
 * one on disk; `verify` tells whether the disk still holds what was last written (the tripwire,
 * threads/thread.ts; under a Pi identity, KOBE-71, nobody but the agent can write it anyway).
 */
export interface ModelFileContent {
  readonly gatewayUrl: string;
  readonly model: RunModel | null;
  readonly token: string;
  readonly runId: string | null;
  /** The run's current span (KOBE-274), for the gateway; absent or null: none. */
  readonly traceparent?: string | null;
}

export function modelFileState(content: ModelFileContent): ModelFileState {
  return {
    v: MODEL_FILE_VERSION,
    gateway_url: content.gatewayUrl,
    model: content.model === null ? null : modelFileModel(content.model),
    token: content.token,
    run_id: content.runId,
    traceparent: content.runId === null ? null : (content.traceparent ?? null),
  };
}

function modelFileModel(model: RunModel): ModelFileModel {
  const { gatewayModel, api, limits, acceptsImages } = model;
  return {
    gateway_model: gatewayModel,
    api,
    ...(acceptsImages === undefined ? {} : { accepts_images: acceptsImages }),
    ...(limits === undefined
      ? {}
      : { max_output_tokens: limits.maxOutputTokens, context_window: limits.contextWindow }),
  };
}

function sameContent(a: ModelFileContent, b: ModelFileContent): boolean {
  return (
    a.token === b.token &&
    a.runId === b.runId &&
    (a.traceparent ?? null) === (b.traceparent ?? null) &&
    a.model?.gatewayModel === b.model?.gatewayModel &&
    a.model?.api === b.model?.api &&
    a.model?.limits?.maxOutputTokens === b.model?.limits?.maxOutputTokens &&
    a.model?.limits?.contextWindow === b.model?.limits?.contextWindow &&
    a.model?.acceptsImages === b.model?.acceptsImages
  );
}

export class ModelFile {
  readonly path: string;
  #content: ModelFileContent;
  /** What the last successful write put on disk (a failed write leaves it behind `#content`). */
  #written: ModelFileContent | undefined;
  #writtenText: string | undefined;
  #chain: Promise<unknown> = Promise.resolve();

  readonly #mode: number;

  /**
   * `mode`: 0600 when Pi runs as the agent's uid; 0640 under a Pi identity (KOBE-71), where the
   * file's group is that Pi's own (the runtime directory is setgid), so only that Pi reads it and
   * nothing but the agent writes it.
   */
  constructor(path: string, initial: ModelFileContent, mode = 0o600) {
    this.path = path;
    this.#content = initial;
    this.#mode = mode;
  }

  get content(): ModelFileContent {
    return this.#content;
  }

  /** Write the initial content (call once, before Pi starts). */
  create(): Promise<void> {
    return this.#write(this.#content);
  }

  update(change: Partial<ModelFileContent>): Promise<void> {
    const next = { ...this.#content, ...change };
    // A no-op only when the disk already holds it: after a failed write, any update rewrites.
    if (this.#written === this.#content && sameContent(next, this.#content)) {
      return this.#chain.then(() => undefined);
    }
    this.#content = next;
    return this.#write(next);
  }

  /** Resolves once every write asked for so far has finished (failed ones included). */
  settled(): Promise<void> {
    return this.#chain.then(() => undefined);
  }

  /**
   * True when the file on disk is byte for byte what this writer last wrote. Queued with the
   * writes (KOBE-607): a write started during the read would otherwise change the expected text
   * between the read and the comparison (or the file under the read), a false tamper.
   */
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

  #write(content: ModelFileContent): Promise<void> {
    const text = JSON.stringify(modelFileState(content));
    const next = this.#chain.then(async () => {
      await writeFileAtomic(this.path, text, this.#mode);
      this.#written = content;
      this.#writtenText = text;
    });
    this.#chain = next.catch(() => undefined);
    return next;
  }
}
