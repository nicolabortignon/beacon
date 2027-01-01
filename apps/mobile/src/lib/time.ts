// Dates and times as people read them (British English). Pure, so it can be unit-tested in Node.

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Milliseconds since the epoch, or null for a missing or malformed timestamp. */
export function parseTime(iso: string | null | undefined): number | null {
  if (iso === null || iso === undefined) return null;
  const time = Date.parse(iso);
  return Number.isNaN(time) ? null : time;
}

/** "12 Dec 2026", in the device's time zone. */
export function formatDate(time: number): string {
  const date = new Date(time);
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

/** "12 Dec 2026 at 14:05", in the device's time zone (24-hour clock, as en-GB). */
export function formatDateTime(time: number): string {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${formatDate(time)} at ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * How long ago `time` was: "just now", "5 minutes ago", "1 hour ago", "yesterday", "3 days ago",
 * then "on 12 Dec 2026". Times in the future (a skewed clock) count as just now.
 */
export function formatTimeAgo(time: number, now: number): string {
  const elapsed = Math.max(0, now - time);
  if (elapsed < 2 * MINUTE_MS) return 'just now';
  if (elapsed < HOUR_MS) return `${Math.floor(elapsed / MINUTE_MS)} minutes ago`;
  if (elapsed < DAY_MS) {
    const hours = Math.floor(elapsed / HOUR_MS);
    return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
  }
  if (elapsed < 2 * DAY_MS) return 'yesterday';
  if (elapsed < 7 * DAY_MS) return `${Math.floor(elapsed / DAY_MS)} days ago`;
  return `on ${formatDate(time)}`;
}

/** The time of day in `timeZone` ("14:05"), or null if the zone isn't known on this device. */
export function formatLocalTime(timeZone: string | null, now: number): string | null {
  if (timeZone === null || timeZone.trim() === '') return null;
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  } catch {
    return null;
  }
}

/** The device's IANA time zone, e.g. "Europe/London", if the platform reports one. */
export function deviceTimeZone(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === 'string' && zone !== '' ? zone : null;
  } catch {
    return null;
  }
}
