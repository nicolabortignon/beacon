import {
  type FeedPage,
  type GroupPostsPage,
  type HashtagList,
  type HashtagPostsPage,
  IDEMPOTENCY_KEY_HEADER,
  type Post,
  type PostBodyRequest
} from '@beacon/core';
import {
  type InfiniteData,
  infiniteQueryOptions,
  type QueryClient,
  type QueryKey,
  queryOptions
} from '@tanstack/react-query';
import {apiFetch} from './http';

/** Posts asked for at a time: the server's default page size. */
export const FEED_PAGE_SIZE = 20;

/** Background checks for new posts happen this often (realtime comes in 0.0.5). */
export const FEED_POLL_MS = 60_000;

const segment = (value: string) => encodeURIComponent(value);

/** Beacon's posts, feeds and hashtags API (v0.0.3), typed from the shared contract. */
export const postsApi = {
  groupPosts: (
    groupId: string,
    {cursor, limit = FEED_PAGE_SIZE}: {cursor?: string | null; limit?: number},
    signal?: AbortSignal
  ) =>
    apiFetch<GroupPostsPage>(`/groups/${segment(groupId)}/posts`, {
      query: {cursor, limit},
      signal
    }),
  /**
   * Creates a post. Sending the same `idempotencyKey` again returns the original post instead of
   * a second one, so a retry after a lost response is safe.
   */
  create: (groupId: string, body: PostBodyRequest, idempotencyKey: string) =>
    apiFetch<Post>(`/groups/${segment(groupId)}/posts`, {
      method: 'POST',
      body,
      headers: {[IDEMPOTENCY_KEY_HEADER]: idempotencyKey}
    }),
  get: (id: string, signal?: AbortSignal) => apiFetch<Post>(`/posts/${segment(id)}`, {signal}),
  edit: (id: string, body: PostBodyRequest) =>
    apiFetch<Post>(`/posts/${segment(id)}`, {method: 'PATCH', body}),
  remove: (id: string) => apiFetch<void>(`/posts/${segment(id)}`, {method: 'DELETE'}),
  pin: (id: string) => apiFetch<Post>(`/posts/${segment(id)}/pin`, {method: 'POST'}),
  unpin: (id: string) => apiFetch<Post>(`/posts/${segment(id)}/pin`, {method: 'DELETE'}),

  feed: (
    {cursor, limit = FEED_PAGE_SIZE}: {cursor?: string | null; limit?: number},
    signal?: AbortSignal
  ) => apiFetch<FeedPage>('/feed', {query: {cursor, limit}, signal}),
  /** Moves the caller's "seen" marker forward to `postId` (never back). */
  markSeen: (postId: string) =>
    apiFetch<void>('/feed/seen', {method: 'POST', body: {postId}}),

  /** Hashtags starting with `q`, most used first. */
  hashtags: ({q, limit}: {q: string; limit?: number}, signal?: AbortSignal) =>
    apiFetch<HashtagList>('/hashtags', {query: {q, limit}, signal}),
  hashtagPosts: (
    tag: string,
    {cursor, limit = FEED_PAGE_SIZE}: {cursor?: string | null; limit?: number},
    signal?: AbortSignal
  ) =>
    apiFetch<HashtagPostsPage>(`/hashtags/${segment(tag)}/posts`, {
      query: {cursor, limit},
      signal
    })
};

/** Which feed: the home feed, a group's posts or a hashtag's. */
export type FeedSource =
  | {kind: 'home'}
  | {kind: 'group'; groupId: string}
  | {kind: 'hashtag'; tag: string};

/** A page of any feed. Group feeds carry `pinned` (first page only); the home feed `seenPostId`. */
export interface FeedPageData {
  items: Post[];
  nextCursor: string | null;
  pinned?: Post[];
  seenPostId?: string | null;
  tag?: string;
}

export type FeedData = InfiniteData<FeedPageData, string | null>;

export const postKeys = {
  detail: (id: string) => ['posts', id] as const
};

export function feedKey(source: FeedSource): QueryKey {
  switch (source.kind) {
    case 'home':
      return ['feed', 'home'];
    case 'group':
      return ['feed', 'group', source.groupId];
    case 'hashtag':
      return ['feed', 'hashtag', source.tag];
  }
}

function fetchFeedPage(
  source: FeedSource,
  cursor: string | null,
  signal: AbortSignal
): Promise<FeedPageData> {
  switch (source.kind) {
    case 'home':
      return postsApi.feed({cursor}, signal);
    case 'group':
      return postsApi.groupPosts(source.groupId, {cursor}, signal);
    case 'hashtag':
      return postsApi.hashtagPosts(source.tag, {cursor}, signal);
  }
}

/**
 * A feed, a page at a time. It isn't refetched when the window regains focus: that would move
 * posts under the reader. `latestPostsQuery` watches for new posts instead.
 */
export function feedQuery(source: FeedSource) {
  return infiniteQueryOptions({
    queryKey: feedKey(source),
    queryFn: ({pageParam, signal}) => fetchFeedPage(source, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor,
    staleTime: FEED_POLL_MS,
    refetchOnWindowFocus: false
  });
}

/**
 * The newest page of a feed, checked every minute and whenever the window regains focus, to tell
 * whether there are posts the feed doesn't show yet. Kept apart from the feed itself (under its
 * own key) so that checking never changes what's on screen.
 */
export function latestPostsQuery(source: FeedSource) {
  return queryOptions({
    queryKey: ['feed-latest', ...feedKey(source).slice(1)],
    queryFn: ({signal}) => fetchFeedPage(source, null, signal),
    staleTime: Infinity,
    refetchInterval: FEED_POLL_MS,
    refetchOnWindowFocus: 'always'
  });
}

export function postQuery(id: string) {
  return queryOptions({
    queryKey: postKeys.detail(id),
    queryFn: ({signal}) => postsApi.get(id, signal)
  });
}

/** IDs are UUIDv7, so later posts have greater IDs: feeds are in descending ID order. */
export function isNewer(id: string, than: string): boolean {
  return id.toLowerCase() > than.toLowerCase();
}

/**
 * Whether `latest` (the newest page, just fetched) has posts that the feed's first page doesn't
 * show (pinned or not) and that are newer than its oldest post. Posts that were deleted, or that
 * only moved onto the newest page because others were deleted, don't count.
 */
export function hasUnseenPosts(
  firstPage: Pick<FeedPageData, 'items' | 'pinned'>,
  latest: readonly Post[]
): boolean {
  const shown = new Set([...(firstPage.pinned ?? []), ...firstPage.items].map(post => post.id));
  const oldest = firstPage.items.at(-1)?.id;
  return latest.some(
    post => !shown.has(post.id) && (oldest === undefined || isNewer(post.id, oldest))
  );
}

// --- Keeping cached feeds in step with what the reader just did ---------------------------------

function updateFeeds(
  queryClient: QueryClient,
  update: (data: FeedData, key: QueryKey) => FeedData
) {
  for (const [key, data] of queryClient.getQueriesData<FeedData>({queryKey: ['feed']})) {
    if (data) queryClient.setQueryData<FeedData>(key, update(data, key));
  }
}

/**
 * The same for the background checks' copies of each feed's newest page (`latestPostsQuery`),
 * which the "New posts" button compares with the feed: they must agree on what the reader did.
 */
function updateLatest(
  queryClient: QueryClient,
  update: (page: FeedPageData, key: QueryKey) => FeedPageData
) {
  for (const [key, page] of queryClient.getQueriesData<FeedPageData>({
    queryKey: ['feed-latest']
  })) {
    if (page) queryClient.setQueryData<FeedPageData>(key, update(page, key));
  }
}

/** `page` with `change` applied to its posts, pinned or not. */
function mapPosts(page: FeedPageData, change: (posts: Post[]) => Post[]): FeedPageData {
  return {...page, items: change(page.items), ...(page.pinned ? {pinned: change(page.pinned)} : {})};
}

function mapPages(data: FeedData, map: (page: FeedPageData, index: number) => FeedPageData) {
  return {...data, pages: data.pages.map(map)};
}

function isGroupFeedOf(key: QueryKey, groupId: string): boolean {
  return key[1] === 'group' && key[2] === groupId;
}

/** Shows `post` (as the server just returned it) wherever it's cached. */
export function storePost(queryClient: QueryClient, post: Post): void {
  queryClient.setQueryData(postKeys.detail(post.id), post);
  const replace = (posts: Post[]) => posts.map(cached => (cached.id === post.id ? post : cached));
  updateFeeds(queryClient, (data, key) => {
    const updated = mapPages(data, page => mapPosts(page, replace));
    return isGroupFeedOf(key, post.group.id) ? movePinned(updated, post) : updated;
  });
  updateLatest(queryClient, page => mapPosts(page, replace));
}

/**
 * In a group's feed, pinned posts are listed apart, most recently pinned first, and the others
 * are in order below. Pinning or unpinning moves a post between the two.
 */
function movePinned(data: FeedData, post: Post): FeedData {
  const [first] = data.pages;
  if (!first) return data;
  const isListedPinned = (first.pinned ?? []).some(pinned => pinned.id === post.id);
  if (post.pinned === isListedPinned) return data;
  const without = mapPages(data, page => ({
    ...page,
    items: page.items.filter(item => item.id !== post.id),
    ...(page.pinned ? {pinned: page.pinned.filter(pinned => pinned.id !== post.id)} : {})
  }));
  if (post.pinned) {
    return mapPages(without, (page, index) =>
      index === 0 ? {...page, pinned: [post, ...(page.pinned ?? [])]} : page
    );
  }
  // Back among the other posts, in its place by ID, if that place has been loaded.
  const lastIndex = without.pages.length - 1;
  let placed = false;
  return mapPages(without, (page, index) => {
    if (placed) return page;
    const at = page.items.findIndex(item => isNewer(post.id, item.id));
    if (at >= 0) {
      placed = true;
      return {...page, items: [...page.items.slice(0, at), post, ...page.items.slice(at)]};
    }
    if (index === lastIndex && page.nextCursor === null) {
      placed = true;
      return {...page, items: [...page.items, post]};
    }
    return page;
  });
}

/** Takes a deleted post out of every cached feed. */
export function forgetPost(queryClient: QueryClient, postId: string): void {
  const without = (posts: Post[]) => posts.filter(post => post.id !== postId);
  updateFeeds(queryClient, data => mapPages(data, page => mapPosts(page, without)));
  updateLatest(queryClient, page => mapPosts(page, without));
  queryClient.removeQueries({queryKey: postKeys.detail(postId), exact: true});
}

/**
 * Forgets what the reader may no longer see after leaving a group, or being removed from it: its
 * feeds (with their background checks), its posts in other cached feeds and its cached posts.
 * When the group's posts stay readable (an open group), only the home feed, which is made of the
 * reader's own groups, loses them.
 */
export function forgetGroupPosts(
  queryClient: QueryClient,
  groupId: string,
  {stillReadable = false}: {stillReadable?: boolean} = {}
): void {
  const notInGroup = (posts: Post[]) => posts.filter(post => post.group.id !== groupId);
  const applies = (key: QueryKey) => key[1] === 'home' || (!stillReadable && key[1] === 'hashtag');
  updateFeeds(queryClient, (data, key) =>
    applies(key) ? mapPages(data, page => mapPosts(page, notInGroup)) : data
  );
  updateLatest(queryClient, (page, key) => (applies(key) ? mapPosts(page, notInGroup) : page));
  if (stillReadable) return;
  queryClient.removeQueries({queryKey: feedKey({kind: 'group', groupId})});
  queryClient.removeQueries({queryKey: ['feed-latest', 'group', groupId]});
  for (const [key, post] of queryClient.getQueriesData<Post>({queryKey: ['posts']})) {
    if (post?.group.id === groupId) queryClient.removeQueries({queryKey: key, exact: true});
  }
}

const PENDING_PREFIX = 'pending:';

/** Whether `post` is one being sent, shown before the server has confirmed it. */
export function isPendingPost(post: Pick<Post, 'id'>): boolean {
  return post.id.startsWith(PENDING_PREFIX);
}

/** IDs of posts this tab added to feeds itself (its own new posts), as opposed to fetched ones. */
const addedHere = new Set<string>();

/** Whether this tab put `post` in the feed itself, rather than fetching it. */
export function wasAddedHere(post: Pick<Post, 'id'>): boolean {
  return isPendingPost(post) || addedHere.has(post.id);
}

/**
 * Puts a post that's being sent at the top of the home feed and its group's feed, then, when
 * `sent` settles, swaps in the server's copy or takes it out again. Resolves with the server's
 * copy; rejects with the error.
 */
export async function insertOptimistically(
  queryClient: QueryClient,
  draft: Omit<Post, 'id'>,
  sent: Promise<Post>
): Promise<Post> {
  const pendingId = `${PENDING_PREFIX}${newIdempotencyKey()}`;
  const pending: Post = {...draft, id: pendingId};
  updateFeeds(queryClient, (data, key) =>
    key[1] === 'home' || isGroupFeedOf(key, draft.group.id)
      ? mapPages(data, (page, index) =>
          index === 0 ? {...page, items: [pending, ...page.items]} : page
        )
      : data
  );
  try {
    const post = await sent;
    addedHere.add(post.id);
    queryClient.setQueryData(postKeys.detail(post.id), post);
    updateFeeds(queryClient, data =>
      mapPages(data, page => ({
        ...page,
        // A refetch may already have brought the post in: never show it twice.
        items: page.items.some(item => item.id === post.id)
          ? page.items.filter(item => item.id !== pendingId)
          : page.items.map(item => (item.id === pendingId ? post : item))
      }))
    );
    return post;
  } catch (error) {
    updateFeeds(queryClient, data =>
      mapPages(data, page => ({...page, items: page.items.filter(item => item.id !== pendingId)}))
    );
    throw error;
  }
}

/**
 * A fresh `Idempotency-Key`: 32 random hex digits. (Not `crypto.randomUUID`, which browsers only
 * offer on HTTPS pages, and a Beacon server may be reached over plain HTTP.)
 */
export function newIdempotencyKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}
