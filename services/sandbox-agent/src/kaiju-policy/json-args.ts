/**
 * Lenient JSON-string arguments for MCP tools (KOBE-881). Models sometimes send an object or array
 * parameter as a string holding JSON (`"outputSchema": "{\"type\":\"object\"}"`). Pi validates tool
 * arguments against the tool's schema before any `tool_call` handler runs (pi-agent-core
 * `prepareToolCall`: `validateToolArguments`, then `beforeToolCall`), and pi-ai's coercion covers
 * only primitives, so such a call failed inside Pi with "must be object" and never reached the
 * Kaiju server or mcp-proxy.
 *
 * This runs in `message_end`, which Pi awaits before it executes the message's tool calls and whose
 * replacement message Pi uses for validation, the `tool_call` event, execution and the session
 * record. So the server decides, the approval is signed over, and mcp-proxy forwards one input:
 * the coerced one. Only top-level parameters of `mcp__*` tools whose schema allows object or array
 * and not string are coerced, and only when the string parses to the declared type.
 *
 * Dependency-free (node builtins only), like the rest of kaiju-policy.
 */

/** Pi's MCP tools are named `mcp__<server>__<tool>`. */
const MCP_TOOL_PREFIX = "mcp__";
/** A tool input line must fit 1 MiB anyway (protocol.ts); a larger string is left for Pi to refuse. */
const MAX_COERCIBLE_LENGTH = 1024 * 1024;
/** Coerced calls remembered until their `tool_call` check takes them (oldest dropped first). */
export const MAX_TRACKED_COERCIONS = 1024;

type JsonType = "object" | "array" | "string" | "other";

/** The parts of Pi's `ToolInfo` this reads. */
export interface ToolInfoLike {
  readonly name: unknown;
  readonly parameters: unknown;
}

/** The parts of a Pi `AgentMessage` this reads. */
export interface MessageLike {
  readonly role: unknown;
  readonly content?: unknown;
  readonly [key: string]: unknown;
}

export interface CoercionResult {
  readonly args: Record<string, unknown>;
  /** Names of the parameters that were parsed from JSON strings, in property order. */
  readonly coerced: readonly string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const own = (record: Record<string, unknown>, key: string): unknown =>
  Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;

/** The JSON types a property schema admits, from `type` and one level of `anyOf`/`oneOf`. */
function declaredTypes(schema: unknown): Set<JsonType> {
  const types = new Set<JsonType>();
  if (!isRecord(schema)) return types;
  const add = (type: unknown) => {
    if (type === "object" || type === "array" || type === "string") types.add(type);
    else if (typeof type === "string") types.add("other");
  };
  const type = own(schema, "type");
  if (Array.isArray(type)) type.forEach(add);
  else add(type);
  for (const key of ["anyOf", "oneOf"]) {
    const members = own(schema, key);
    if (!Array.isArray(members)) continue;
    for (const member of members) {
      if (!isRecord(member)) continue;
      const memberType = own(member, "type");
      if (Array.isArray(memberType)) memberType.forEach(add);
      else add(memberType);
    }
  }
  return types;
}

function jsonTypeOf(value: unknown): JsonType {
  if (Array.isArray(value)) return "array";
  if (isRecord(value)) return "object";
  return typeof value === "string" ? "string" : "other";
}

/** The parsed value when `text` is JSON of a type the schema wants (object/array), else undefined. */
function coerceOne(text: string, schema: unknown): unknown {
  if (text.length > MAX_COERCIBLE_LENGTH) return undefined;
  const types = declaredTypes(schema);
  if (types.has("string") || (!types.has("object") && !types.has("array"))) return undefined;
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  return types.has(jsonTypeOf(parsed)) ? parsed : undefined;
}

/**
 * Parse top-level string arguments whose parameter schema says object or array (never string).
 * Pure: returns `args` itself when nothing changed, otherwise a new object.
 */
export function coerceJsonStringArgs(
  args: Record<string, unknown>,
  schema: unknown,
): CoercionResult {
  const properties = isRecord(schema) ? own(schema, "properties") : undefined;
  if (!isRecord(properties)) return { args, coerced: [] };
  const coerced: string[] = [];
  const entries = Object.entries(args).map(([name, value]): [string, unknown] => {
    if (typeof value !== "string") return [name, value];
    const parsed = coerceOne(value, own(properties, name));
    if (parsed === undefined) return [name, value];
    coerced.push(name);
    return [name, parsed];
  });
  if (coerced.length === 0) return { args, coerced };
  return { args: ownDataObject(entries), coerced };
}

/**
 * A new object with these own properties, in order. Defined, never assigned: an argument named
 * `__proto__` stays an own key instead of setting the prototype.
 */
function ownDataObject(entries: readonly (readonly [string, unknown])[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of entries) {
    Object.defineProperty(out, name, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/**
 * The `message_end` side: coerces the MCP tool calls of each finished assistant message and
 * remembers, per tool call id, which parameters changed (the `tool_call` check reports them to the
 * agent, which logs them).
 */
export class JsonArgCoercer {
  readonly #tools: () => readonly ToolInfoLike[];
  readonly #coerced = new Map<string, readonly string[]>();

  constructor(tools: () => readonly ToolInfoLike[]) {
    this.#tools = tools;
  }

  /** A `message_end` handler result: the replacement message, or undefined to keep it. */
  onMessageEnd(event: { readonly message: MessageLike }): { message: MessageLike } | undefined {
    const { message } = event;
    if (message.role !== "assistant" || !Array.isArray(message.content)) return undefined;
    const content: unknown[] = message.content;
    if (!content.some((part) => isMcpCall(part))) return undefined;
    const schemas = this.#schemas();
    let changed = false;
    const next = content.map((part) => {
      if (!isMcpCall(part)) return part;
      const result = coerceJsonStringArgs(part.arguments, schemas.get(part.name));
      if (result.coerced.length === 0) return part;
      changed = true;
      this.#remember(part.id, result.coerced);
      return { ...part, arguments: result.args };
    });
    return changed ? { message: { ...message, content: next } } : undefined;
  }

  /** The parameters coerced for this call, once. */
  take(toolCallId: string): readonly string[] | undefined {
    const names = this.#coerced.get(toolCallId);
    this.#coerced.delete(toolCallId);
    return names;
  }

  #schemas(): Map<string, unknown> {
    const schemas = new Map<string, unknown>();
    let tools: readonly ToolInfoLike[];
    try {
      tools = this.#tools();
    } catch {
      return schemas;
    }
    if (!Array.isArray(tools)) return schemas;
    for (const tool of tools) {
      if (
        isRecord(tool) &&
        typeof tool.name === "string" &&
        tool.name.startsWith(MCP_TOOL_PREFIX)
      ) {
        schemas.set(tool.name, tool.parameters);
      }
    }
    return schemas;
  }

  #remember(toolCallId: unknown, names: readonly string[]): void {
    if (typeof toolCallId !== "string") return;
    this.#coerced.delete(toolCallId);
    this.#coerced.set(toolCallId, names);
    while (this.#coerced.size > MAX_TRACKED_COERCIONS) {
      const oldest = this.#coerced.keys().next().value;
      if (oldest === undefined) break;
      this.#coerced.delete(oldest);
    }
  }
}

interface McpCallPart {
  readonly type: "toolCall";
  readonly id: unknown;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

function isMcpCall(part: unknown): part is McpCallPart {
  return (
    isRecord(part) &&
    part.type === "toolCall" &&
    typeof part.name === "string" &&
    part.name.startsWith(MCP_TOOL_PREFIX) &&
    part.argumentsError === undefined &&
    isRecord(part.arguments)
  );
}

/** The slice of Pi's `ExtensionAPI` this uses (structural). */
export interface MessageEndApiLike {
  on(
    event: "message_end",
    handler: (event: { readonly message: MessageLike }) => { message: MessageLike } | undefined,
  ): unknown;
  getAllTools(): readonly ToolInfoLike[];
}

function isMessageEndApi(pi: unknown): pi is MessageEndApiLike {
  const api = pi as Partial<MessageEndApiLike>;
  return typeof api.on === "function" && typeof api.getAllTools === "function";
}

/** Register the coercion on a Pi that has the API; undefined (nothing coerced) on one without. */
export function registerJsonArgCoercion(pi: unknown): JsonArgCoercer | undefined {
  if (!isMessageEndApi(pi)) return undefined;
  const coercer = new JsonArgCoercer(() => pi.getAllTools());
  pi.on("message_end", (event) => coercer.onMessageEnd(event));
  return coercer;
}
