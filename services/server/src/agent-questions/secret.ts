import type { AskUserInput } from "@kaiju/protocol";
import { looksSecret } from "../mcp/elicitation/form.js";

/**
 * AU-9: a question whose title, prompt, hint, option or label looks like a question for a
 * password, token, key or other secret is refused whole (`secret_question`), with the connector
 * form's own check (EL-3, `looksSecret`): a prompt-injected agent must not phish keys.
 */
export function looksSecretQuestion(input: AskUserInput): boolean {
  const texts: string[] = [];
  if (input.title !== undefined) texts.push(input.title);
  for (const q of input.questions) {
    texts.push(q.prompt);
    if (q.hint !== undefined) texts.push(q.hint);
    if (q.placeholder !== undefined) texts.push(q.placeholder);
    if (q.yes_label !== undefined) texts.push(q.yes_label);
    if (q.no_label !== undefined) texts.push(q.no_label);
    for (const o of q.options ?? []) {
      texts.push(o.label);
      if (o.description !== undefined) texts.push(o.description);
    }
  }
  return texts.some((text) => looksSecret(text, {}));
}
