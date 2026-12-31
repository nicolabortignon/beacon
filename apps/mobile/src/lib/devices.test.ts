import type { Session } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { describeDevice, lastActiveLabel, mobileUserAgent, revokedOthersMessage, signOutLabel, sortSessions } from './devices';

const session = (overrides: Partial<Session>): Session => ({
  id: 's',
  client: 'web',
  userAgent: null,
  ip: null,
  createdAt: '2026-12-01T12:00:00Z',
  lastSeenAt: '2026-12-30T12:00:00Z',
  expiresAt: '2027-01-29T12:00:00Z',
  current: false,
  ...overrides,
});

describe('mobileUserAgent', () => {
  it('names the app, platform and device', () => {
    expect(mobileUserAgent({ appVersion: '0.0.2', os: 'iOS', osVersion: '18.2', model: 'iPhone' })).toBe('Beacon/0.0.2 (iOS 18.2; iPhone)');
  });

  it('keeps header values to printable ASCII without brackets or semicolons', () => {
    expect(mobileUserAgent({ appVersion: '0.0.2', os: 'Android', osVersion: '15', model: 'Pixel (9); Pro\u00e9\n' })).toBe(
      'Beacon/0.0.2 (Android 15; Pixel 9 Pro)',
    );
    expect(mobileUserAgent({ appVersion: '', os: 'Android', osVersion: '', model: '' })).toBe('Beacon/0 (Android 0; Unknown device)');
  });
});

describe('describeDevice', () => {
  it('reads the user agent this app sends, in both directions', () => {
    const ua = mobileUserAgent({ appVersion: '0.0.2', os: 'Android', osVersion: '15', model: 'Pixel 9' });
    expect(describeDevice(ua, 'mobile')).toEqual({ name: 'Pixel 9', detail: 'Beacon 0.0.2 · Android 15' });
  });

  it('names common browsers and systems', () => {
    const cases: [string, string][] = [
      ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15', 'Safari on macOS'],
      ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Chrome on Windows'],
      ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0', 'Edge on Windows'],
      ['Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', 'Firefox on Linux'],
      ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1', 'Safari on iPhone'],
      ['Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', 'Chrome on Android'],
    ];
    for (const [ua, name] of cases) expect(describeDevice(ua, 'web').name).toBe(name);
  });

  it('falls back to the kind of client', () => {
    expect(describeDevice(null, 'web')).toEqual({ name: 'Web browser', detail: null });
    expect(describeDevice('okhttp/4.12.0', 'mobile')).toEqual({ name: 'Beacon app', detail: null });
  });
});

describe('sortSessions', () => {
  it('puts this device first, then the most recently active', () => {
    const sorted = sortSessions([
      session({ id: 'old', lastSeenAt: '2026-12-01T12:00:00Z' }),
      session({ id: 'recent', lastSeenAt: '2026-12-29T12:00:00Z' }),
      session({ id: 'this', current: true, lastSeenAt: '2026-11-01T12:00:00Z' }),
    ]);
    expect(sorted.map((s) => s.id)).toEqual(['this', 'recent', 'old']);
  });
});

describe('lastActiveLabel', () => {
  it('says how long ago the device was used', () => {
    const now = Date.parse('2026-12-30T12:00:00Z');
    expect(lastActiveLabel(session({ lastSeenAt: '2026-12-30T11:59:30Z' }), now)).toBe('Active just now');
    expect(lastActiveLabel(session({ lastSeenAt: '2026-12-30T09:00:00Z' }), now)).toBe('Active 3 hours ago');
    expect(lastActiveLabel(session({ lastSeenAt: 'not a date' }), now)).toBe('Last active time unknown');
  });
});

describe('revokedOthersMessage', () => {
  it('counts the devices that were signed out', () => {
    expect(revokedOthersMessage(0)).toBe('No other devices were signed in.');
    expect(revokedOthersMessage(1)).toBe('Signed out of 1 other device.');
    expect(revokedOthersMessage(3)).toBe('Signed out of 3 other devices.');
  });
});

describe('signOutLabel', () => {
  it('tells devices with the same name apart by when they were last used', () => {
    const now = Date.parse('2026-12-30T12:00:00Z');
    const phone = mobileUserAgent({ appVersion: '0.0.2', os: 'iOS', osVersion: '18.2', model: 'iPhone' });
    const work = session({ client: 'mobile', userAgent: phone, lastSeenAt: '2026-12-30T09:00:00Z' });
    const old = session({ client: 'mobile', userAgent: phone, lastSeenAt: 'garbage' });
    expect(signOutLabel(work, now)).toBe('Sign out of iPhone, active 3 hours ago');
    expect(signOutLabel(old, now)).toBe('Sign out of iPhone, last active time unknown');
  });
});
