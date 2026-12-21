/**
 * Icon suggestions (KOBE-1035, spec 5.14, AB-19): up to six names from Kaiju's icon set ranked
 * by the words of the agent's name, role and description (no image generation). A word matches
 * an icon whose name holds it, or one of the icons its topic lists.
 */
const TOPICS: Readonly<Record<string, readonly string[]>> = {
  report: ["file-text", "chart-bar", "newspaper", "clipboard-list"],
  summary: ["file-text", "newspaper", "notebook"],
  sales: ["chart-line", "trending-up", "dollar-sign", "shopping-cart"],
  revenue: ["dollar-sign", "chart-line", "trending-up"],
  finance: ["dollar-sign", "wallet", "receipt", "landmark", "calculator"],
  budget: ["wallet", "calculator", "dollar-sign"],
  invoice: ["receipt", "dollar-sign"],
  close: ["calculator", "receipt", "calendar"],
  data: ["database", "table", "chart-bar"],
  sql: ["database", "table"],
  analytics: ["chart-bar", "chart-pie", "chart-line"],
  code: ["code", "terminal", "git-branch", "bug"],
  review: ["list-checks", "search", "git-branch"],
  bug: ["bug", "wrench"],
  support: ["headphones", "message-square", "inbox"],
  customer: ["users", "headphones", "message-square"],
  email: ["mail", "inbox"],
  mail: ["mail", "inbox"],
  meeting: ["calendar", "users"],
  schedule: ["calendar"],
  research: ["microscope", "search", "library", "book-open"],
  docs: ["book-open", "file-text", "library"],
  legal: ["scale", "landmark", "shield"],
  security: ["shield", "lock"],
  hr: ["users", "briefcase"],
  hiring: ["users", "briefcase"],
  marketing: ["megaphone", "target", "palette"],
  design: ["palette", "pencil"],
  writing: ["pencil", "file-text", "notebook"],
  translate: ["languages", "globe"],
  project: ["kanban", "list-checks", "workflow"],
  plan: ["kanban", "map", "compass", "target"],
  ops: ["server", "cloud", "workflow", "wrench"],
  infra: ["server", "cloud", "cpu"],
  shipping: ["truck", "package"],
  learn: ["graduation-cap", "book-open", "lightbulb"],
  health: ["stethoscope", "heart", "activity"],
  idea: ["lightbulb", "sparkles"],
};

export const ICON_SUGGESTIONS_MAX = 6;

export function suggestAgentIcons(
  names: readonly string[],
  text: readonly string[],
): readonly string[] {
  const words = text
    .join(" ")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
  const score = new Map<string, number>();
  const bump = (name: string, by: number) => {
    if (names.includes(name)) score.set(name, (score.get(name) ?? 0) + by);
  };
  for (const word of words) {
    const stem = word.replace(/(ing|s)$/, "");
    for (const name of names)
      if (name.split("-").some((p) => p === word || p === stem)) bump(name, 3);
    for (const name of TOPICS[word] ?? TOPICS[stem] ?? []) bump(name, 2);
  }
  return [...score.entries()]
    .sort((a, b) => b[1] - a[1] || names.indexOf(a[0]) - names.indexOf(b[0]))
    .slice(0, ICON_SUGGESTIONS_MAX)
    .map(([name]) => name);
}
