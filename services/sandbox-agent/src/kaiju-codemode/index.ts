import { createCodemodeExtension } from "@earendil-works/pi-coding-agent";
import { keepCodemodeActive, type ActiveToolsApiLike } from "./activate.js";

/**
 * kaiju-codemode (KOBE-1076): Pi's own `codemode` tool for the agents that have it on, instead of
 * `builtin:codemode`, for one reason: Pi has no flag or setting to leave out the script helpers
 * that call models (`models.classify`, `models.generateImages`, …). They would be model calls no
 * policy check sees, so scripts do not get them: `models` is not declared at all.
 *
 * The script runs in Pi's WebAssembly VM with no file, network, process or timer access; every
 * `tools.*` call goes through Pi's tool pipeline, so kaiju-policy asks the server about each one
 * (`parent_tool_call_id`), and Kaiju's own tools and executor run it as for a direct call.
 *
 * `mode: "on"`: the agent's tools stay declared beside `codemode`. Neither option can be changed
 * from a settings file. Loaded before kaiju-policy, root-owned and read-only in the image
 * (`/opt/kaiju/pi-extensions/kaiju-codemode`), importing only Pi's own package and this directory.
 */
export default async function kaijuCodemode(pi: ActiveToolsApiLike): Promise<void> {
  // First, so the tool is active when Pi's extension writes its prompt section.
  keepCodemodeActive(pi);
  await createCodemodeExtension({ models: false, mode: "on" })(pi as never);
}
