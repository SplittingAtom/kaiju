/**
 * Rounds a dollar amount to `decimals` places (6 by default: micro-dollars, how costs are stored;
 * estimates shown to members use 4). The one rounding used for cost figures (KOBE-1108).
 */
export function roundUsd(x: number, decimals = 6): number {
  const scale = 10 ** decimals;
  return Math.round(x * scale) / scale;
}
