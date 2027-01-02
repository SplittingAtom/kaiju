import { withConnectorTaskResult } from "@kaiju/protocol";

/**
 * The message a completed connector task posts into its conversation (KOBE-987, TK-1): the
 * server's fixed preamble and one fenced, untrusted block with the result as text. Text content
 * is passed on as it is; other content (images, audio, resources) is named, not inlined; a
 * result with no text gives its structured content as JSON.
 */
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function resultText(result: Record<string, unknown>): string {
  const content = Array.isArray(result.content) ? result.content : [];
  const parts = content.map((item) => {
    if (!isObject(item)) return "[content omitted]";
    if (item.type === "text" && typeof item.text === "string") return item.text;
    const kind = typeof item.type === "string" ? item.type.slice(0, 32) : "unknown";
    return `[${kind} content omitted]`;
  });
  const texts = parts.filter((p) => p !== "");
  if (texts.length > 0) return texts.join("\n\n");
  if (isObject(result.structuredContent)) return JSON.stringify(result.structuredContent);
  return "(The task finished without a result.)";
}

export function resumeMessage(
  connector: string,
  tool: string,
  result: Record<string, unknown>,
): string {
  return withConnectorTaskResult({
    connector,
    tool,
    status: result.isError === true ? "failed" : "completed",
    text: resultText(result),
  });
}

/** The resumed run's client key: a second attempt (another replica, a retry) gets the same run. */
export const resumeClientKey = (taskRef: string): string => `${RESUME_KEY_PREFIX}${taskRef}`;

/** Also how a run that a task resumed is known later (`runs/started-by.ts`): never change it. */
export const RESUME_KEY_PREFIX = "connector-task:";
