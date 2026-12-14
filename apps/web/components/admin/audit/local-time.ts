const MINUTE_MS = 60_000;

/**
 * A `datetime-local` value (the viewer's time zone) as an ISO date-time, or undefined. With
 * `endOfMinute`, a value without seconds means the last millisecond of that minute, so "To 10:30"
 * includes an event at 10:30:45 (the server's bound is inclusive).
 */
export function localToIso(value: string, { endOfMinute = false } = {}): string | undefined {
  if (value === "") return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  const wholeMinute = endOfMinute && /T\d{2}:\d{2}$/.test(value);
  return new Date(date.getTime() + (wholeMinute ? MINUTE_MS - 1 : 0)).toISOString();
}

/** An ISO date-time as a `datetime-local` value in the viewer's time zone (minutes). */
export function isoToLocal(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

/** The viewer's time zone, for the From/To hint. */
export function viewerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "your time zone";
  } catch {
    return "your time zone";
  }
}
