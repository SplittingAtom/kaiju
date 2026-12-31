/**
 * Puts `codemode` in Pi's active tools (KOBE-1076). Pi registers it inactive, and its MCP extension
 * activates it only with `autoEnableCodemode`, which Kaiju keeps off. This extension is loaded only
 * for an agent with codemode on, so it always activates it. kaiju-policy loads later and still
 * removes what the run hides; the server still decides every call.
 */
export const CODEMODE_TOOL = "codemode";

/** Before each prompt, ahead of Pi writing its `codemode` prompt section (`before_agent_start`). */
const EVENTS = ["session_start", "input", "before_agent_start"] as const;

/** The slice of Pi's `ExtensionAPI` this uses (structural). */
export interface ActiveToolsApiLike {
  on(event: (typeof EVENTS)[number], handler: () => unknown): unknown;
  getActiveTools(): string[];
  setActiveTools(names: string[]): void;
}

export function keepCodemodeActive(pi: ActiveToolsApiLike): void {
  const activate = () => {
    const active = pi.getActiveTools();
    if (!active.includes(CODEMODE_TOOL)) pi.setActiveTools([...active, CODEMODE_TOOL]);
  };
  for (const event of EVENTS) pi.on(event, activate);
}
