import type {Post} from '@beacon/core';
import {describe, expect, it} from 'vitest';
import {createQueryClient} from '../../lib/queryClient';
import {type FeedData, type FeedPageData, feedKey, postKeys} from '../../lib/posts';
import {design, postFixture} from '../../test/fixtures';
import {patchCachedPost} from './postCache';

function feed(pages: FeedPageData[]): FeedData {
  return {pages, pageParams: pages.map((_, index) => (index === 0 ? null : `cursor-${index}`))};
}

describe('patchCachedPost', () => {
  it('changes every cached copy of the post, each from its own fields', () => {
    const queryClient = createQueryClient();
    const fresh = postFixture(2, {body: 'Edited since', commentCount: 4});
    const stale = postFixture(2, {commentCount: 3});
    const other = postFixture(1);
    queryClient.setQueryData(postKeys.detail(fresh.id), fresh);
    queryClient.setQueryData<FeedData>(feedKey({kind: 'home'}), feed([{items: [stale], nextCursor: 'c'}, {items: [other], nextCursor: null}]));
    queryClient.setQueryData<FeedData>(
      feedKey({kind: 'group', groupId: design.id}),
      feed([{items: [other], pinned: [stale], nextCursor: null}])
    );
    queryClient.setQueryData<FeedPageData>(['feed-latest', 'home'], {items: [stale], nextCursor: null});

    patchCachedPost(queryClient, fresh.id, post => ({...post, commentCount: post.commentCount + 1}));

    expect(queryClient.getQueryData<Post>(postKeys.detail(fresh.id))).toEqual({
      ...fresh,
      commentCount: 5
    });
    const home = queryClient.getQueryData<FeedData>(feedKey({kind: 'home'}));
    expect(home?.pages[0]?.items[0]).toEqual({...stale, commentCount: 4});
    expect(home?.pages[1]?.items[0]).toBe(other);
    const group = queryClient.getQueryData<FeedData>(feedKey({kind: 'group', groupId: design.id}));
    expect(group?.pages[0]?.pinned?.[0]).toEqual({...stale, commentCount: 4});
    expect(
      queryClient.getQueryData<FeedPageData>(['feed-latest', 'home'])?.items[0]?.commentCount
    ).toBe(4);
  });

  it('leaves feeds without the post as they were', () => {
    const queryClient = createQueryClient();
    const data = feed([{items: [postFixture(1)], nextCursor: null}]);
    queryClient.setQueryData<FeedData>(feedKey({kind: 'home'}), data);

    patchCachedPost(queryClient, postFixture(9).id, post => ({...post, seenCount: 1}));

    expect(queryClient.getQueryData(feedKey({kind: 'home'}))).toBe(data);
    expect(queryClient.getQueryData(postKeys.detail(postFixture(9).id))).toBeUndefined();
  });
});
