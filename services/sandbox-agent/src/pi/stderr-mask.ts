/**
 * Token-like text in Pi's stderr, masked before the tail is logged (KOBE-911 review): the logger
 * redacts by field name, not inside a free-text field. The session token reaches Pi through the
 * kaiju-models extension, not its environment, so this is a second line of defence.
 */
const PATTERNS: readonly [RegExp, string][] = [
  [/\b(bearer\s+)[^\s"',;]+/gi, "$1***"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "***"],
  [/\b(?:sk|pk|rk|ghp|gho|ghs|hdn|xox[abp])[-_][A-Za-z0-9_-]{8,}/g, "***"],
  [
    /\b(api[_-]?key|access[_-]?token|token|secret|password|passwd|authorization)(["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi,
    "$1$2***",
  ],
];

export function maskSecrets(text: string): string {
  return PATTERNS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}
