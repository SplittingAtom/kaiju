// Kubernetes quantities as the metrics API writes them (KOBE-851): CPU in nanocores (`654664697n`),
// microcores, millicores or cores; memory in bytes with a binary or decimal suffix (`888492Ki`).
// Approximate numbers for display, not quota arithmetic (that is `sandbox/quantities.ts`).

const SUFFIX: Readonly<Record<string, number>> = {
  n: 1e-9,
  u: 1e-6,
  m: 1e-3,
  "": 1,
  k: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  P: 1e15,
  E: 1e18,
  Ki: 2 ** 10,
  Mi: 2 ** 20,
  Gi: 2 ** 30,
  Ti: 2 ** 40,
  Pi: 2 ** 50,
  Ei: 2 ** 60,
};

const PATTERN = /^(\d+(?:\.\d+)?)(n|u|m|k|M|G|T|P|E|Ki|Mi|Gi|Ti|Pi|Ei)?$/;

/** The quantity's value in base units (cores, bytes); undefined when it is not one. */
export function parseQuantity(q: unknown): number | undefined {
  if (typeof q !== "string") return undefined;
  const m = PATTERN.exec(q.trim());
  if (!m?.[1]) return undefined;
  const factor = SUFFIX[m[2] ?? ""];
  return factor === undefined ? undefined : Number(m[1]) * factor;
}

/** CPU cores, rounded to millicores. */
export const cpuCores = (q: unknown): number | undefined => {
  const v = parseQuantity(q);
  return v === undefined ? undefined : Math.round(v * 1000) / 1000;
};

/** Bytes, whole. */
export const bytes = (q: unknown): number | undefined => {
  const v = parseQuantity(q);
  return v === undefined ? undefined : Math.round(v);
};
