const formatter = new Intl.RelativeTimeFormat('en-GB', { numeric: 'auto' });

/** Seconds, then the unit they are counted in, from the smallest unit up. */
const STEPS: readonly (readonly [number, Intl.RelativeTimeFormatUnit])[] = [
  [60, 'second'],
  [60, 'minute'],
  [24, 'hour'],
  [7, 'day'],
  [4.345, 'week'],
  [12, 'month'],
  [Number.POSITIVE_INFINITY, 'year'],
];

/**
 * A date as people say it: "5 minutes ago", "yesterday", "3 weeks ago". `seconds` is a point in time as seconds
 * since 1970 (what git prints); `now` is in milliseconds. A moment in the future reads "in 2 hours".
 */
export function relativeTime(seconds: number, now: number = Date.now()): string {
  let value = seconds - now / 1000;
  for (const [size, unit] of STEPS) {
    if (Math.abs(value) < size) return formatter.format(Math.round(value), unit);
    value /= size;
  }
  return formatter.format(Math.round(value), 'year');
}

/** The full date and time, for a tooltip. */
export function absoluteTime(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}
