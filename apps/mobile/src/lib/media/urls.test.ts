import type { MediaUrls } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { createApiClient } from '../api';
import { downloadRequest, imagePathFor, largeImagePath, mediaRequest } from './urls';

const api = createApiClient({ baseUrl: 'https://beacon.example.com', token: 'tok_123', userAgent: 'Beacon/0.0.4 (iOS 18.2; iPhone)' });
const ID = '0190a3c4-5e6f-7a8b-9c0d-1e2f3a4b5c6d';

describe('mediaRequest', () => {
  it('prefixes a media path with the server and sends the bearer token and the app’s User-Agent', () => {
    expect(mediaRequest(api, `/api/v1/media/${ID}/large`)).toEqual({
      uri: `https://beacon.example.com/api/v1/media/${ID}/large`,
      headers: { Authorization: 'Bearer tok_123', 'User-Agent': 'Beacon/0.0.4 (iOS 18.2; iPhone)' },
    });
  });

  it('works for servers on a port and plain http on the local network', () => {
    const local = createApiClient({ baseUrl: 'http://192.168.1.103:8100', token: 't' });
    expect(mediaRequest(local, `/api/v1/media/${ID}/thumb`)?.uri).toBe(`http://192.168.1.103:8100/api/v1/media/${ID}/thumb`);
  });

  it('refuses anything that isn’t a path on the server, so the token never goes elsewhere', () => {
    for (const path of [
      `https://cdn.example.net/api/v1/media/${ID}/large`,
      `//cdn.example.net/api/v1/media/${ID}/large`,
      `/\\cdn.example.net/api/v1/media/${ID}/large`,
      `/\t/cdn.example.net/x`,
      `api/v1/media/${ID}/large`,
      '',
    ]) {
      expect(mediaRequest(api, path), path).toBeNull();
    }
  });
});

describe('downloadRequest', () => {
  it('asks for the file as a download', () => {
    expect(downloadRequest(api, `/api/v1/media/${ID}/full`)?.uri).toBe(`https://beacon.example.com/api/v1/media/${ID}/full?download=1`);
    expect(downloadRequest(api, `/api/v1/media/${ID}/full?v=2`)?.uri).toBe(`https://beacon.example.com/api/v1/media/${ID}/full?v=2&download=1`);
    expect(downloadRequest(api, 'https://elsewhere.example/file.pdf')).toBeNull();
  });
});

describe('imagePathFor', () => {
  const urls: MediaUrls = { full: '/full', large: '/large', thumb: '/thumb' };

  it('uses thumb for boxes it fills sharply, large for bigger ones', () => {
    expect(imagePathFor(urls, 300)).toBe('/thumb');
    expect(imagePathFor(urls, 400)).toBe('/thumb');
    expect(imagePathFor(urls, 401)).toBe('/large');
    expect(imagePathFor(urls, 3000)).toBe('/large');
  });

  it('falls back to the next variant up when one is missing', () => {
    expect(imagePathFor({ full: '/full', large: '/large', thumb: null }, 100)).toBe('/large');
    expect(imagePathFor({ full: '/full', large: null, thumb: null }, 100)).toBe('/full');
    expect(imagePathFor({ full: '/full', large: null, thumb: '/thumb' }, 900)).toBe('/full');
  });
});

describe('largeImagePath', () => {
  it('uses large, as a placed image and the grid’s single image do, or full when there is none', () => {
    expect(largeImagePath({ full: '/full', large: '/large', thumb: '/thumb' })).toBe('/large');
    expect(largeImagePath({ full: '/full', large: null, thumb: null })).toBe('/full');
  });
});
