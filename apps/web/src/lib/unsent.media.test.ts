import {beforeEach, describe, expect, it} from 'vitest';
import {design, groupRefOf, owner, summaryOf} from '../test/fixtures';
import {fileFixture, imageFixture} from '../test/mediaFixtures';
import {createQueryClient} from './queryClient';
import {
  keepUnsentPosts,
  restoreKeptUnsentPosts,
  type UnsentPost,
  unsentPostsKey
} from './unsent';

const withMedia: UnsentPost = {
  id: `unsent:${'b'.repeat(32)}`,
  group: groupRefOf(design),
  author: summaryOf(owner),
  body: '',
  attachments: [imageFixture(1, {altText: 'The canal'}), fileFixture(2)],
  linkPreview: false,
  createdAt: '2026-12-31T09:00:00Z',
  idempotencyKey: 'c'.repeat(32),
  status: 'failed',
  error: 'Not available yet.',
  maybePosted: false
};

beforeEach(() => {
  sessionStorage.clear();
});

describe('unsent posts with media, kept when a session ends', () => {
  it('come back with their attachments and link preview choice', () => {
    const before = createQueryClient({maxRetries: 0});
    before.setQueryData(unsentPostsKey, [withMedia]);
    keepUnsentPosts(before, owner.id);

    const after = createQueryClient({maxRetries: 0});
    restoreKeptUnsentPosts(after, owner.id);

    expect(after.getQueryData(unsentPostsKey)).toEqual([withMedia]);
  });

  it('are dropped when an attachment points anywhere but Beacon’s media', () => {
    /** Keeps the post with its image's full variant at `full`, and restores what was kept. */
    const restoredWith = (full: string) => {
      const image = imageFixture(1);
      sessionStorage.setItem(
        'beacon.unsentPosts',
        JSON.stringify({
          userId: owner.id,
          posts: [{...withMedia, attachments: [{...image, urls: {...image.urls, full}}]}]
        })
      );
      const queryClient = createQueryClient({maxRetries: 0});
      restoreKeptUnsentPosts(queryClient, owner.id);
      return queryClient.getQueryData<UnsentPost[]>(unsentPostsKey) ?? [];
    };

    expect(restoredWith('/api/v1/media/abc/full')).toHaveLength(1);
    const elsewhere = ['https://elsewhere.example/a.png', 'javascript:alert(1)', '/api/v1/users'];
    for (const full of elsewhere) expect(restoredWith(full)).toEqual([]);
  });
});
