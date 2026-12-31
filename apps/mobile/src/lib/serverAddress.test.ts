import { normalizeServerUrl } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { addressForEditing, displayHost } from './serverAddress';

describe('addressForEditing', () => {
  it('keeps an http:// address whole, so editing and resubmitting it stays on http', () => {
    expect(addressForEditing('http://192.168.1.103:8100')).toBe('http://192.168.1.103:8100');
  });

  it('hides https://, which is the default when no scheme is typed', () => {
    expect(addressForEditing('https://beacon.example.com')).toBe('beacon.example.com');
  });

  it('round-trips through normalizeServerUrl without changing the server', () => {
    for (const url of ['http://192.168.1.103:8100', 'https://beacon.example.com', 'https://[::1]:8443']) {
      expect(normalizeServerUrl(addressForEditing(url))).toEqual({ ok: true, url });
    }
  });
});

describe('displayHost', () => {
  it('shows the address without its scheme', () => {
    expect(displayHost('http://192.168.1.103:8100')).toBe('192.168.1.103:8100');
    expect(displayHost('https://beacon.example.com')).toBe('beacon.example.com');
  });
});
