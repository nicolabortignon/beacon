// How devices are named: the user agent this app sends, and readable names for the sessions shown
// under "Signed-in devices". Pure, so it can be unit-tested in Node.

import type { ClientKind, Session } from '@beacon/core';
import { formatDate, formatTimeAgo, parseTime } from './time';

export interface AppDevice {
  readonly appVersion: string;
  readonly os: 'iOS' | 'Android';
  readonly osVersion: string;
  /** "iPhone", "iPad", or the Android model, e.g. "Pixel 9". */
  readonly model: string;
}

/**
 * `Beacon/0.0.2 (iOS 18.2; iPhone)`. Header values must be printable ASCII (Android's HTTP client
 * rejects anything else), and the brackets and semicolon are kept out of the values so it parses.
 */
export function mobileUserAgent(device: AppDevice): string {
  const clean = (value: string, fallback: string) => value.replace(/[^\x20-\x7e]|[();]/g, '').trim() || fallback;
  return `Beacon/${clean(device.appVersion, '0')} (${device.os} ${clean(device.osVersion, '0')}; ${clean(device.model, 'Unknown device')})`;
}

export interface DeviceDescription {
  /** "iPhone", "Pixel 9", "Chrome on macOS" */
  readonly name: string;
  /** "Beacon 0.0.2 · iOS 18.2", when known. */
  readonly detail: string | null;
}

const BEACON_APP = /^Beacon\/(\S+) \((iOS|Android) ([^;)]*); ([^)]*)\)/;

/** A readable name for the device behind a session, from its user agent. */
export function describeDevice(userAgent: string | null, client: ClientKind): DeviceDescription {
  const ua = userAgent?.trim() ?? '';
  const app = BEACON_APP.exec(ua);
  if (app !== null) {
    const [, version, os, osVersion, model] = app;
    return { name: model !== undefined && model !== '' ? model : `${os} device`, detail: `Beacon ${version} · ${os} ${osVersion}` };
  }
  if (client === 'web') {
    const browser = browserName(ua);
    const os = osName(ua);
    if (browser !== null) return { name: os !== null ? `${browser} on ${os}` : browser, detail: null };
    return { name: os !== null ? `Web browser on ${os}` : 'Web browser', detail: null };
  }
  return { name: 'Beacon app', detail: osName(ua) };
}

function browserName(ua: string): string | null {
  // Order matters: Edge and Opera also say Chrome, and Chrome also says Safari.
  if (/Edg(?:e|A|iOS)?\//.test(ua)) return 'Edge';
  if (/OPR\/|Opera/.test(ua)) return 'Opera';
  if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox';
  if (/Chrome\/|CriOS\//.test(ua)) return 'Chrome';
  if (/Version\/[\d.]+.*Safari\//.test(ua)) return 'Safari';
  return null;
}

function osName(ua: string): string | null {
  // iOS user agents say "like Mac OS X", and Android ones say Linux, so check those first.
  if (/iPad/.test(ua)) return 'iPad';
  if (/iPhone|iPod/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return 'Android';
  if (/Windows/.test(ua)) return 'Windows';
  if (/CrOS/.test(ua)) return 'ChromeOS';
  if (/Macintosh|Mac OS X/.test(ua)) return 'macOS';
  if (/Linux/.test(ua)) return 'Linux';
  return null;
}

/** This device first, then the most recently active. */
export function sortSessions(sessions: readonly Session[]): Session[] {
  return [...sessions].sort((a, b) => {
    if (a.current !== b.current) return a.current ? -1 : 1;
    return (parseTime(b.lastSeenAt) ?? 0) - (parseTime(a.lastSeenAt) ?? 0);
  });
}

/** "Active just now", "Active 3 hours ago", "Active on 12 Dec 2026". */
export function lastActiveLabel(session: Session, now: number): string {
  const lastSeen = parseTime(session.lastSeenAt);
  return lastSeen === null ? 'Last active time unknown' : `Active ${formatTimeAgo(lastSeen, now)}`;
}

/**
 * The screen reader name of a device's sign-out button: "Sign out of iPhone, active 3 hours ago".
 * The activity tells devices with the same name apart.
 */
export function signOutLabel(session: Session, now: number): string {
  const { name } = describeDevice(session.userAgent, session.client);
  const activity = lastActiveLabel(session, now);
  return `Sign out of ${name}, ${activity.charAt(0).toLowerCase()}${activity.slice(1)}`;
}

/** "Signed in 12 Dec 2026". */
export function signedInLabel(session: Session): string | null {
  const created = parseTime(session.createdAt);
  return created === null ? null : `Signed in ${formatDate(created)}`;
}

/** Read out after "Sign out of all other devices". */
export function revokedOthersMessage(revoked: number): string {
  if (revoked <= 0) return 'No other devices were signed in.';
  return revoked === 1 ? 'Signed out of 1 other device.' : `Signed out of ${revoked} other devices.`;
}
