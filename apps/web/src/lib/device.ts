import type {Session} from '@beacon/core';

// Rough and readable is enough here: the label only helps people recognise their own devices.
// Order matters: Edge and Opera also claim to be Chrome, and Chrome claims to be Safari.
const BROWSERS: [RegExp, string][] = [
  [/\bEdg(e|A|iOS)?\//, 'Edge'],
  [/\b(OPR|Opera)\//, 'Opera'],
  [/\b(Firefox|FxiOS)\//, 'Firefox'],
  [/\b(Chrome|CriOS|Chromium)\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*\bSafari\//, 'Safari']
];

const SYSTEMS: [RegExp, string][] = [
  [/\b(iPhone|iPad|iPod)\b|\biOS\b/, 'iOS'],
  [/\bAndroid\b/, 'Android'],
  [/\bWindows\b/, 'Windows'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\b(Macintosh|Mac OS X)\b/, 'macOS'],
  [/\bLinux\b/, 'Linux']
];

function first(table: [RegExp, string][], userAgent: string): string | undefined {
  return table.find(([pattern]) => pattern.test(userAgent))?.[1];
}

/** A short name for the device behind a session: "Firefox on Windows", "Beacon app on iOS". */
export function describeDevice({client, userAgent}: Pick<Session, 'client' | 'userAgent'>): string {
  const agent = userAgent ?? '';
  const system = first(SYSTEMS, agent);
  if (client === 'mobile') return system ? `Beacon app on ${system}` : 'Beacon app';
  const browser = first(BROWSERS, agent);
  if (browser) return system ? `${browser} on ${system}` : browser;
  return system ? `Browser on ${system}` : 'Unknown browser';
}
