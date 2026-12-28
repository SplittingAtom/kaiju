import type { PiModelApi } from "@kaiju/protocol/sandbox-wire";

/**
 * Model wiring for the Pi processes of this sandbox (KOBE-41): where the model gateway is, the
 * kaiju-models extension to load, and the sandbox's rotating `kobe.model-gateway` session token.
 * Absent when the pod has no model gateway access (or the agent runs outside Kaiju's pods): Pi then
 * has no provider and refuses prompts, as before KOBE-41.
 */
export interface ModelTokenSource {
  /** The current token (waits for the first trade). */
  current(): Promise<string>;
  /** Called with every new token; returns the unsubscribe function. */
  onChange(listener: (token: string) => void): () => void;
}

export interface ModelWiring {
  /** `KAIJU_MODEL_GATEWAY_URL`: an http(s) origin, no credentials. */
  readonly gatewayUrl: string;
  /** The kaiju-models extension file (root-owned, read-only). */
  readonly extension: string;
  readonly tokens: ModelTokenSource;
}

/** A run's model as the server resolved it from the catalog (`run.start.config.model`). */
export interface RunModel {
  readonly gatewayModel: string;
  readonly api: PiModelApi;
  /** `run.start.config.model_limits` (KOBE-259); absent from an older server. */
  readonly limits?: RunModelLimits;
  /**
   * `run.start.config.model_accepts_images` (KOBE-1144): the catalog's image input. Absent from an
   * older server (and for compaction and branch summaries): the model is declared with images.
   */
  readonly acceptsImages?: boolean;
}

export interface RunModelLimits {
  readonly maxOutputTokens: number;
  readonly contextWindow: number;
}
