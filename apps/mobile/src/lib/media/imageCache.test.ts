import { describe, expect, it } from 'vitest';
import { composerTileCachePolicy, imageCachePolicy, viewerImagePath, viewerPlaceholder } from './imageCache';

const large = { uri: 'https://beacon.example.com/api/v1/media/m-1/large', headers: { Authorization: 'Bearer t' } };

describe('imageCachePolicy', () => {
  it('keeps post images on disk too, and chat images in memory only', () => {
    expect(imageCachePolicy(false)).toBe('disk');
    expect(imageCachePolicy(true)).toBe('memory');
  });
});

describe('composerTileCachePolicy', () => {
  it('keeps the photos picked for a chat message in memory only, and a post’s as before', () => {
    expect(composerTileCachePolicy('message')).toBe('memory');
    expect(composerTileCachePolicy('post')).toBe('disk');
  });
});

describe('viewerPlaceholder', () => {
  it('shows a post image’s large variant while its full one loads, or else its ThumbHash', () => {
    expect(viewerPlaceholder(large, 'abc', false)).toBe(large);
    expect(viewerPlaceholder(null, 'abc', false)).toEqual({ thumbhash: 'abc' });
    expect(viewerPlaceholder(null, null, false)).toBeUndefined();
  });

  it('never loads a chat image’s placeholder from the server, which would keep it on disk', () => {
    expect(viewerPlaceholder(large, 'abc', true)).toEqual({ thumbhash: 'abc' });
    expect(viewerPlaceholder(large, null, true)).toBeUndefined();
  });
});

describe('viewerImagePath', () => {
  const urls = { full: '/api/v1/media/m-1/full', large: '/api/v1/media/m-1/large', thumb: '/api/v1/media/m-1/thumb' };

  it('shows a post image’s full variant, as it always has', () => {
    expect(viewerImagePath({ urls, animated: false }, false)).toBe(urls.full);
    expect(viewerImagePath({ urls, animated: true }, false)).toBe(urls.full);
  });

  it('shows a chat image’s large variant, so no 4,096 px decode stays in memory', () => {
    expect(viewerImagePath({ urls, animated: false }, true)).toBe(urls.large);
  });

  it('shows full for a chat image without a large variant, and for an animated GIF, whose large is a still', () => {
    expect(viewerImagePath({ urls: { ...urls, large: null }, animated: false }, true)).toBe(urls.full);
    expect(viewerImagePath({ urls, animated: true }, true)).toBe(urls.full);
  });
});
