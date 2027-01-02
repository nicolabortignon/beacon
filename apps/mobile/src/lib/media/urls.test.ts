import type { MediaUrls, PersonPhoto } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { createApiClient } from '../api';
import { createPhotoSource, downloadRequest, imagePathFor, largeImagePath, mediaRequest, photoPathFor } from './urls';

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

describe('photoPathFor', () => {
  const photo: PersonPhoto = { thumb: `/api/v1/media/${ID}/thumb`, large: `/api/v1/media/${ID}/large` };

  it('uses the 128 px thumb for avatars up to 128 device pixels, and large above', () => {
    expect(photoPathFor(photo, 64)).toBe(photo.thumb);
    expect(photoPathFor(photo, 128)).toBe(photo.thumb);
    expect(photoPathFor(photo, 176)).toBe(photo.large);
    expect(photoPathFor(photo, 264)).toBe(photo.large);
  });

  it('keeps the thumb for a list row on a 3× phone (44 pt is 132 px): a tenth larger looks the same', () => {
    expect(photoPathFor(photo, 44 * 3)).toBe(photo.thumb);
    expect(photoPathFor(photo, 48 * 3)).toBe(photo.large);
  });
});

describe('createPhotoSource', () => {
  const photo: PersonPhoto = { thumb: `/api/v1/media/${ID}/thumb`, large: `/api/v1/media/${ID}/large` };
  const headers = { Authorization: 'Bearer tok_123', 'User-Agent': 'Beacon/0.0.4 (iOS 18.2; iPhone)' };

  it('asks the connected server for the variant the avatar’s size needs on this screen, with the token', () => {
    const onThreeX = createPhotoSource(api, 3);
    expect(onThreeX(photo, 40)).toEqual({ uri: `https://beacon.example.com/api/v1/media/${ID}/thumb`, headers });
    expect(onThreeX(photo, 88)).toEqual({ uri: `https://beacon.example.com/api/v1/media/${ID}/large`, headers });
    expect(createPhotoSource(api, 1)(photo, 88)?.uri).toBe(`https://beacon.example.com/api/v1/media/${ID}/thumb`);
  });

  it('gives nothing for someone without a photo', () => {
    const source = createPhotoSource(api, 2);
    expect(source(null, 44)).toBeNull();
    expect(source(undefined, 44)).toBeNull();
  });

  it('never sends the token off the server, nor anywhere on it but a photo, whatever the photo says', () => {
    const source = createPhotoSource(api, 2);
    expect(source({ thumb: `https://tracker.example/${ID}/thumb`, large: `https://tracker.example/${ID}/large` }, 44)).toBeNull();
    expect(source({ thumb: `//tracker.example/${ID}/thumb`, large: photo.large }, 44)).toBeNull();
    // Live chat messages come unchecked from the realtime stream.
    expect(source({ thumb: '/api/v1/auth/logout', large: photo.large }, 44)).toBeNull();
    expect(source({ thumb: photo.thumb } as PersonPhoto, 44)).toBeNull();
    expect(source('photo.jpg' as unknown as PersonPhoto, 44)).toBeNull();
  });

  it('answers the same request for the same photo and size, so avatars aren’t reloaded when a list redraws', () => {
    const source = createPhotoSource(api, 2);
    expect(source(photo, 44)).toBe(source({ ...photo }, 44));
    expect(source(photo, 40)).toBe(source(photo, 44));
  });
});
