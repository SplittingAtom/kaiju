import type { PromptDefinition } from "./api/site/connector-prompts";

/**
 * A connector prompt's definition as readable text in a fixed order (KOBE-1043, like
 * `toolDefinitionText` of KOBE-1042): title, description, then one line per field in the order
 * the server lists them. Diffing two of these shows the whole change.
 */
export function promptDefinitionText(def: PromptDefinition): string {
  const fields = def.arguments.map((a) => {
    const shownAs = a.title ? `, shown as ${a.title}` : "";
    const description = a.description ? `: ${a.description}` : "";
    return `  ${a.name} (${a.required ? "required" : "optional"})${shownAs}${description}`;
  });
  return [
    `Title: ${def.title ? def.title : "(no title)"}`,
    `Description: ${def.description ? def.description : "(no description)"}`,
    fields.length === 0 ? "Fields: none" : "Fields:",
    ...fields,
  ].join("\n");
}
