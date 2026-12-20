import { stringify } from "yaml";
import { FRONTMATTER_KEYS, type AgentDefinition, type AgentScenarioInput } from "./schema.js";

/**
 * Canonical export of an agent (spec §6.3): frontmatter keys in schema order, YAML 1.2 block
 * style without line folding, then the prompt and one trailing newline. Byte-identical for equal
 * definitions, and `parseAgentFile` reads it back unchanged.
 */
export function serializeAgentFile(
  definition: AgentDefinition,
  /**
   * The agent's test scenarios (KOBE-1032): written last, as `kaiju.scenarios`, when there are
   * any; `parseAgentFile` reads them back.
   */
  options: { readonly scenarios?: readonly AgentScenarioInput[] } = {},
): string {
  const source = definition.frontmatter as Readonly<Record<string, unknown>>;
  const ordered: Record<string, unknown> = {};
  for (const key of FRONTMATTER_KEYS) {
    if (source[key] !== undefined) ordered[key] = source[key];
  }
  const scenarios = options.scenarios ?? [];
  if (scenarios.length > 0) {
    ordered.kaiju = {
      scenarios: scenarios.map((s) => ({
        title: s.title,
        prompt: s.prompt,
        ...(s.expected === undefined ? {} : { expected: s.expected }),
      })),
    };
  }
  const yaml = stringify(ordered, {
    version: "1.2",
    lineWidth: 0,
    minContentWidth: 0,
    aliasDuplicateObjects: false,
  });
  const prompt = definition.prompt;
  return `---\n${yaml}---\n${prompt === "" ? "" : `${prompt}\n`}`;
}
