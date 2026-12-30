import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { URL as ExpoNativeURL } from 'whatwg-url-minimum';
import { normalizeServerUrl } from './serverUrl';

const accepts = (input: string, url: string) => expect(normalizeServerUrl(input)).toEqual({ ok: true, url });

// Expo installs whatwg-url-minimum as the global URL on iOS and Android, so every case runs
// against it as well as against Node's URL.
describe.each([
  ['Node', globalThis.URL],
  ['Expo native (whatwg-url-minimum)', ExpoNativeURL as unknown as typeof URL],
])('normalizeServerUrl with the %s URL implementation', (_name, implementation) => {
  beforeEach(() => {
    vi.stubGlobal('URL', implementation);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('adds https:// when no scheme is given', () => {
    accepts('beacon.example.com', 'https://beacon.example.com');
  });

  it('trims surrounding whitespace', () => {
    accepts('  beacon.example.com \n', 'https://beacon.example.com');
  });

  it('keeps an explicit http:// or https://', () => {
    accepts('http://beacon.local', 'http://beacon.local');
    accepts('https://beacon.example.com', 'https://beacon.example.com');
  });

  it('lower-cases the scheme and host', () => {
    accepts('HTTPS://Beacon.Example.COM', 'https://beacon.example.com');
  });

  it('strips trailing slashes, paths, query strings and fragments', () => {
    accepts('https://beacon.example.com///', 'https://beacon.example.com');
    accepts('beacon.example.com/groups/42?tab=posts#top', 'https://beacon.example.com');
  });

  it('supports IP addresses with ports', () => {
    accepts('192.168.1.103:8100', 'https://192.168.1.103:8100');
    accepts('http://192.168.1.103:8100/', 'http://192.168.1.103:8100');
    accepts('localhost:8080', 'https://localhost:8080');
    accepts('[::1]:8080', 'https://[::1]:8080');
  });

  it('drops default ports and credentials', () => {
    accepts('https://beacon.example.com:443', 'https://beacon.example.com');
    accepts('http://beacon.local:80/', 'http://beacon.local');
    accepts('https://someone:secret@beacon.example.com', 'https://beacon.example.com');
  });

  it('rejects empty input', () => {
    expect(normalizeServerUrl('')).toEqual({ ok: false, error: { kind: 'empty' } });
    expect(normalizeServerUrl('   ')).toEqual({ ok: false, error: { kind: 'empty' } });
  });

  it('rejects schemes other than http and https', () => {
    expect(normalizeServerUrl('ftp://beacon.example.com')).toEqual({
      ok: false,
      error: { kind: 'unsupported-scheme', scheme: 'ftp' },
    });
    expect(normalizeServerUrl('mailto:someone@example.com')).toEqual({
      ok: false,
      error: { kind: 'unsupported-scheme', scheme: 'mailto' },
    });
    expect(normalizeServerUrl('javascript:alert(1)')).toEqual({
      ok: false,
      error: { kind: 'unsupported-scheme', scheme: 'javascript' },
    });
  });

  it('rejects http or https that is missing its colon', () => {
    for (const input of ['http//x', 'https//x', 'https//192.168.1.103:8100', 'HTTPS//beacon.example.com/']) {
      expect(normalizeServerUrl(input), input).toEqual({ ok: false, error: { kind: 'invalid' } });
    }
  });

  it('accepts a host followed by a double slash', () => {
    accepts('beacon.example.com//feed', 'https://beacon.example.com');
    accepts('nas.local//groups', 'https://nas.local');
    accepts('localhost//', 'https://localhost');
  });

  it('rejects input that is not a server address', () => {
    for (const input of ['https://', 'http://', 'beacon example.com', '192.168.1.103:99999', '/groups', 'https:///groups', '[::1']) {
      expect(normalizeServerUrl(input), input).toEqual({ ok: false, error: { kind: 'invalid' } });
    }
  });
});
