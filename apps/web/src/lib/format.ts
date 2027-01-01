/** Locale of Beacon's interface copy. */
const LOCALE = 'en-GB';

const relative = new Intl.RelativeTimeFormat(LOCALE, {numeric: 'auto'});
const relativeAlways = new Intl.RelativeTimeFormat(LOCALE, {numeric: 'always'});
const date = new Intl.DateTimeFormat(LOCALE, {day: 'numeric', month: 'short', year: 'numeric'});
const dateTime = new Intl.DateTimeFormat(LOCALE, {dateStyle: 'medium', timeStyle: 'short'});
const fullDateTime = new Intl.DateTimeFormat(LOCALE, {dateStyle: 'full', timeStyle: 'long'});

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long to wait, for "Try again …": "in 30 seconds", "in 2 minutes", "in 1 hour". */
export function formatWait(seconds: number | undefined): string {
  const wait = Math.max(1, Math.ceil(seconds ?? MINUTE));
  if (wait < MINUTE) return relativeAlways.format(wait, 'second');
  if (wait < HOUR) return relativeAlways.format(Math.ceil(wait / MINUTE), 'minute');
  return relativeAlways.format(Math.ceil(wait / HOUR), 'hour');
}

/** "5 Jan 2027" */
export function formatDate(iso: string): string {
  return date.format(new Date(iso));
}

/** "5 Jan 2027, 10:00", in the browser's time zone. */
export function formatDateTime(iso: string): string {
  return dateTime.format(new Date(iso));
}

/** "Tuesday 5 January 2027 at 10:00:05 GMT", to the second, in the browser's time zone. */
export function formatFullDateTime(iso: string): string {
  return fullDateTime.format(new Date(iso));
}

/**
 * When something was last active: "Active now" within two minutes, then "Active 5 minutes ago",
 * "Active yesterday" and so on up to a week, then "Active on 5 Jan 2027".
 */
export function formatLastActive(iso: string, now = Date.now()): string {
  const ago = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (ago < 2 * MINUTE) return 'Active now';
  if (ago < HOUR) return `Active ${relative.format(-Math.floor(ago / MINUTE), 'minute')}`;
  if (ago < DAY) return `Active ${relative.format(-Math.floor(ago / HOUR), 'hour')}`;
  if (ago < 7 * DAY) return `Active ${relative.format(-Math.floor(ago / DAY), 'day')}`;
  return `Active on ${formatDate(iso)}`;
}

/**
 * When something was posted, briefly: "just now" within a minute, then "5 minutes ago",
 * "3 hours ago", "yesterday" and so on up to a week, then the date ("5 Jan 2027"). A time in the
 * future (a clock running fast) counts as just now.
 */
export function formatRelativeTime(iso: string, now = Date.now()): string {
  const ago = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (ago < MINUTE) return 'just now';
  if (ago < HOUR) return relative.format(-Math.floor(ago / MINUTE), 'minute');
  if (ago < DAY) return relative.format(-Math.floor(ago / HOUR), 'hour');
  if (ago < 7 * DAY) return relative.format(-Math.floor(ago / DAY), 'day');
  return formatDate(iso);
}

/** The time of day in `timeZone` ("14:05"), or null when the zone isn't one the browser knows. */
export function formatLocalTime(timeZone: string, now = Date.now()): string | null {
  try {
    return new Intl.DateTimeFormat(LOCALE, {timeStyle: 'short', timeZone}).format(now);
  } catch {
    return null;
  }
}

/** "1 device", "3 devices" */
export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}
