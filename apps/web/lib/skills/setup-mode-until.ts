/** "Dec 19, 2026, 10:00 AM" for when Setup mode turns itself off; the raw text if it isn't a date. */
export function setupModeUntilText(until: string | null): string {
  if (!until) return "";
  const date = new Date(until);
  if (Number.isNaN(date.getTime())) return until;
  return date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}
