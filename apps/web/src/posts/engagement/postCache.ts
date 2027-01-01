import type {Post} from '@beacon/core';
import type {QueryClient} from '@tanstack/react-query';
import {type FeedData, type FeedPageData, postKeys} from '../../lib/posts';

/** `posts` with `change` applied to the one with `id`, or the same array if it isn't there. */
function patchIn(posts: Post[], id: string, change: (post: Post) => Post): Post[] {
  return posts.some(post => post.id === id)
    ? posts.map(post => (post.id === id ? change(post) : post))
    : posts;
}

function patchPage(page: FeedPageData, id: string, change: (post: Post) => Post): FeedPageData {
  const items = patchIn(page.items, id, change);
  const pinned = page.pinned && patchIn(page.pinned, id, change);
  if (items === page.items && pinned === page.pinned) return page;
  return {...page, items, ...(pinned ? {pinned} : {})};
}

/**
 * Applies `change` to every cached copy of a post: its own query, the feeds and their background
 * checks. Each copy changes from its own fields, so a reaction or a count can be updated without
 * carrying one copy's other fields into the rest (unlike `storePost`, which stores one post
 * everywhere).
 */
export function patchCachedPost(
  queryClient: QueryClient,
  postId: string,
  change: (post: Post) => Post
): void {
  queryClient.setQueryData<Post>(postKeys.detail(postId), post => post && change(post));
  for (const [key, data] of queryClient.getQueriesData<FeedData>({queryKey: ['feed']})) {
    if (!data) continue;
    const pages = data.pages.map(page => patchPage(page, postId, change));
    if (pages.some((page, index) => page !== data.pages[index])) {
      queryClient.setQueryData<FeedData>(key, {...data, pages});
    }
  }
  for (const [key, page] of queryClient.getQueriesData<FeedPageData>({queryKey: ['feed-latest']})) {
    if (!page) continue;
    const patched = patchPage(page, postId, change);
    if (patched !== page) queryClient.setQueryData<FeedPageData>(key, patched);
  }
}
