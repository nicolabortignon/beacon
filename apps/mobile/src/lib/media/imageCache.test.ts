import { describe, expect, it } from 'vitest';
import { imageCachePolicy, viewerPlaceholder } from './imageCache';

const large = { uri: 'https://beacon.example.com/api/v1/media/m-1/large', headers: { Authorization: 'Bearer t' } };

describe('imageCachePolicy', () => {
  it('keeps post images on disk too, and chat images in memory only', () => {
    expect(imageCachePolicy(false)).toBe('disk');
    expect(imageCachePolicy(true)).toBe('memory');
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
