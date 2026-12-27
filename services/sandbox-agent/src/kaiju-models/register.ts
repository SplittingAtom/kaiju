import type { Model, Provider } from "@earendil-works/pi-ai";
import {
  KAIJU_PROVIDER_ID,
  PRE_RENAME_PROVIDER_ID,
  RUN_TOKEN_UI_TITLE,
  type ModelFileModel,
  type ModelFileState,
} from "./protocol.js";
import {
  createKaijuProvider,
  kaijuModel,
  type KaijuProviderDeps,
  type PiAiLike,
} from "./provider.js";
import { takeModelFilePath } from "./state-file.js";
import { withTimeout } from "./timeout.js";
import { ContextRecorder, takeContextFilePath } from "./context-capture.js";
import {
  BranchSummaryCommand,
  type BranchSummaryContextLike,
  type TreePreparationLike,
} from "./branch-summary.js";

const RUN_TOKEN_WAIT_MS = 5_000;

/** The same limits (KOBE-259) and image input (KOBE-1144): else Pi gets the model again. */
function sameModelLimits(a: ModelFileModel, b: ModelFileModel): boolean {
  return (
    a.max_output_tokens === b.max_output_tokens &&
    a.context_window === b.context_window &&
    a.accepts_images === b.accepts_images
  );
}

/** The registration logic of kaiju-models, apart from `index.ts` so tests can load it without Pi. */
export interface InputContextLike {
  readonly model?: { readonly provider: string; readonly id: string } | undefined;
  /** Pi's extension UI; in RPC mode a dialog is answered by the agent (the run token's channel). */
  readonly ui?: {
    readonly input?: (title: string, placeholder?: string) => Promise<string | undefined>;
  };
  /** Pi's session (read-only): the branch the prompt extends, from the root to the leaf. */
  readonly sessionManager?: { readonly getBranch: () => readonly unknown[] };
}

/** A model as a session records it (`model_change`, or an answer's `provider` and `model`). */
export interface RecordedModel {
  readonly provider: string;
  readonly modelId: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/**
 * The model a session branch is on, the way Pi 1.0.0 restores it on resume (`getBranchSelection`,
 * without virtual models, which Kaiju never registers): the latest `model_change` or answer on the
 * branch, whichever is nearer the leaf. Undefined when the branch records none.
 */
export function branchModel(branch: readonly unknown[]): RecordedModel | undefined {
  for (let i = branch.length - 1; i >= 0; i -= 1) {
    const entry = branch[i];
    if (!isRecord(entry)) continue;
    if (entry.type === "model_change") {
      const { provider, modelId } = entry;
      return typeof provider === "string" && typeof modelId === "string"
        ? { provider, modelId }
        : undefined;
    }
    const message = entry.type === "message" ? entry.message : undefined;
    if (isRecord(message) && message.role === "assistant") {
      const { provider, model } = message;
      return typeof provider === "string" && typeof model === "string"
        ? { provider, modelId: model }
        : undefined;
    }
  }
  return undefined;
}

/**
 * The branch is on `gatewayModel` (or records no model, so there is no switch to record). A branch
 * recorded before the rename names the provider `kobe` (KOBE-827): the same models, so no switch.
 */
function branchIsOn(ctx: InputContextLike, gatewayModel: string): boolean {
  const recorded = branchModel(ctx.sessionManager?.getBranch() ?? []);
  return (
    recorded === undefined ||
    ((recorded.provider === KAIJU_PROVIDER_ID || recorded.provider === PRE_RENAME_PROVIDER_ID) &&
      recorded.modelId === gatewayModel)
  );
}

/** The slice of Pi's `ExtensionAPI` kaiju-models uses (structural, so no Pi package dependency). */
export interface ExtensionApiLike {
  registerProvider(provider: Provider): void;
  on(
    event: "input" | "session_before_compact",
    handler: (event: unknown, ctx: InputContextLike) => Promise<void>,
  ): unknown;
  on(
    event: "session_before_tree",
    handler: (
      event: { readonly preparation?: TreePreparationLike },
      ctx: InputContextLike,
    ) => Promise<{ cancel: true } | undefined>,
  ): unknown;
  /** Pi's `registerCommand` (the branch summary, KOBE-548); absent in older test doubles. */
  registerCommand?(
    name: string,
    options: {
      description?: string;
      handler: (args: string, ctx: BranchSummaryContextLike) => Promise<void>;
    },
  ): void;
  setModel(model: Model): Promise<boolean>;
}

export interface KaijuModelsDeps {
  readonly env: Record<string, string | undefined>;
  readonly readState: (file: string) => Promise<ModelFileState>;
  readonly pi: PiAiLike;
  readonly apis: KaijuProviderDeps["apis"];
  readonly warn: (message: string) => void;
}

/**
 * Register the `kaiju` provider from the model file and keep Pi's selected model in step with it:
 * the agent writes the run's model into the file before every prompt, and Pi runs `input`
 * handlers before it validates the selected model (verified Pi 1.0.0; the same hook the faux
 * model in Kaiju's tests relies on), so a model change between runs needs no Pi restart.
 */
/** Taken from the environment once per Pi process; a reload registers the same file again. */
let modelFile: string | undefined;
/** The context viewer's capture (KOBE-470); one recorder per Pi process, like the model file. */
let contextRecorder: ContextRecorder | null | undefined;

export async function registerKaijuModels(
  api: ExtensionApiLike,
  deps: KaijuModelsDeps,
): Promise<void> {
  const file = (modelFile ??= takeModelFilePath(deps.env));
  if (file === undefined) {
    // Without a model file there is nothing to register: Pi has no provider and refuses prompts.
    deps.warn("kaiju-models: no model file (KAIJU_MODEL_FILE); no model registered");
    return;
  }
  if (contextRecorder === undefined) {
    const contextFile = takeContextFilePath(deps.env);
    contextRecorder =
      contextFile === undefined ? null : new ContextRecorder(contextFile, { warn: deps.warn });
  }
  const recorder = contextRecorder;
  const build = (initial: ModelFileState) =>
    createKaijuProvider({
      pi: deps.pi,
      initial,
      readState: () => deps.readState(file),
      runToken: (runId) => (held?.runId === runId ? held.token : undefined),
      apis: deps.apis,
      warn: deps.warn,
      ...(recorder === null
        ? {}
        : {
            onCallEnded: (model, context, options, result) =>
              recorder.record(model, context, options, result),
          }),
    });
  /** The active run's gateway token, fetched once per run over Pi's RPC channel; memory only. */
  let held: { readonly runId: string; readonly token: string } | undefined;
  const refreshRunToken = async (state: ModelFileState, ctx: InputContextLike): Promise<void> => {
    if (state.run_id === null) {
      held = undefined;
      return;
    }
    if (held?.runId === state.run_id || ctx.ui?.input === undefined) return;
    held = undefined;
    try {
      // Never hold the prompt on an agent that does not answer (an older one, or a bare RPC driver).
      const token = await withTimeout(ctx.ui.input(RUN_TOKEN_UI_TITLE), RUN_TOKEN_WAIT_MS);
      if (typeof token === "string" && token.length > 0) held = { runId: state.run_id, token };
    } catch (error) {
      deps.warn(`kaiju-models: run token unavailable: ${(error as Error).message}`);
    }
  };
  const readOrWarn = async (): Promise<ModelFileState | undefined> => {
    try {
      return await deps.readState(file);
    } catch (error) {
      deps.warn(`kaiju-models: ${(error as Error).message}`);
      return undefined;
    }
  };
  let registered = await deps.readState(file);
  api.registerProvider(build(registered));
  // A compaction (KOBE-213) sends Pi no prompt, so `input` never fires for it: fetch the
  // compaction run's token when Pi starts summarizing (before its first model call). The agent
  // selected the model before sending `compact` (Pi reads it before this hook).
  api.on("session_before_compact", async (_event, ctx) => {
    const state = await readOrWarn();
    if (state !== undefined) await refreshRunToken(state, ctx);
  });
  // A branch summary (KOBE-548) runs as an extension command, which skips `input` handlers (spike
  // KOBE-541 note 2): fetch its run's token when Pi starts the tree navigation, as for compaction.
  // The agent selected the model first. The command's guard cancels a branch without a message.
  const branchSummary = new BranchSummaryCommand(deps.warn);
  api.on("session_before_tree", async (event, ctx) => {
    const cancel = branchSummary.beforeTree(event.preparation);
    if (cancel !== undefined) return cancel;
    const state = await readOrWarn();
    if (state !== undefined) await refreshRunToken(state, ctx);
    return undefined;
  });
  api.registerCommand?.(branchSummary.name, {
    description: "Kaiju: summarise the branch left (sandbox agent only)",
    handler: (_args, ctx) => branchSummary.handle(ctx),
  });
  api.on("input", async (_event, ctx) => {
    const state = await readOrWarn();
    if (state === undefined) return;
    await refreshRunToken(state, ctx);
    const wanted = state.model;
    if (wanted === null) return;
    const selected = ctx.model?.provider === KAIJU_PROVIDER_ID ? ctx.model.id : undefined;
    // Limits changed (KOBE-259: an admin edited the catalog) re-select the same model.
    const sameLimits = registered.model !== null && sameModelLimits(registered.model, wanted);
    // KOBE-279: a Pi started on a branch point knows only the run's model (the model file), so it
    // cannot restore the branch's and starts on the run's without recording a switch. Selecting
    // it again records the `model_change` on the branch (after the agent's `kaiju.branch` marker,
    // before the prompt: `input` runs first), so the chat shows the change where it happened.
    if (selected === wanted.gateway_model && sameLimits && branchIsOn(ctx, wanted.gateway_model)) {
      return;
    }
    if (registered.model?.gateway_model !== wanted.gateway_model || !sameLimits) {
      api.registerProvider(build(state));
      registered = state;
    }
    if (!(await api.setModel(kaijuModel(state.gateway_url, wanted)))) {
      deps.warn(`kaiju-models: Pi did not accept model ${wanted.gateway_model}`);
    }
  });
}
