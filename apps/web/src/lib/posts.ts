import type {components} from '@beacon/api';
import {IDEMPOTENCY_KEY_HEADER, type Post} from '@beacon/core';
import {
  type InfiniteData,
  infiniteQueryOptions,
  type QueryClient,
  type QueryKey,
  queryOptions
} from '@tanstack/react-query';
import {api, contractData} from './api';

type Schemas = components['schemas'];

/** Posts asked for at a time: the server's default page size. */
export const FEED_PAGE_SIZE = 20;

/**
 * Background checks for new posts happen this often while the realtime stream isn't live; while it
 * is, its events prompt them and this becomes a fallback (see live/).
 */
export const FEED_POLL_MS = 60_000;

/**
 * Beacon's posts, feeds and hashtags API (v0.0.3). Every call is typed from the server's OpenAPI
 * contract (@beacon/api): its path, method, parameters, body and answer. Writes carry the CSRF
 * header (see lib/api.ts).
 */
export const postsApi = {
  groupPosts: (
    groupId: string,
    {cursor, limit = FEED_PAGE_SIZE}: {cursor?: string | null; limit?: number},
    signal?: AbortSignal
  ) =>
    contractData(
      api.GET('/api/v1/groups/{id}/posts', {
        params: {path: {id: groupId}, query: {cursor: cursor || undefined, limit}},
        signal
      })
    ),
  /**
   * Creates a post. Sending the same `idempotencyKey` again returns the original post instead of
   * a second one, so a retry after a lost response is safe.
   */
  create: (groupId: string, body: Schemas['CreatePostRequest'], idempotencyKey: string) =>
    contractData(
      api.POST('/api/v1/groups/{id}/posts', {
        params: {path: {id: groupId}, header: {[IDEMPOTENCY_KEY_HEADER]: idempotencyKey}},
        body
      })
    ),
  get: (id: string, signal?: AbortSignal) =>
    contractData(api.GET('/api/v1/posts/{id}', {params: {path: {id}}, signal})),
  edit: (id: string, body: Schemas['UpdatePostRequest']) =>
    contractData(api.PATCH('/api/v1/posts/{id}', {params: {path: {id}}, body})),
  remove: (id: string) => contractData(api.DELETE('/api/v1/posts/{id}', {params: {path: {id}}})),
  pin: (id: string) => contractData(api.POST('/api/v1/posts/{id}/pin', {params: {path: {id}}})),
  unpin: (id: string) =>
    contractData(api.DELETE('/api/v1/posts/{id}/pin', {params: {path: {id}}})),

  feed: (
    {cursor, limit = FEED_PAGE_SIZE}: {cursor?: string | null; limit?: number},
    signal?: AbortSignal
  ) =>
    contractData(
      api.GET('/api/v1/feed', {params: {query: {cursor: cursor || undefined, limit}}, signal})
    ),
  /** Moves the caller's "seen" marker forward to `postId` (never back). */
  markSeen: (postId: string) => contractData(api.POST('/api/v1/feed/seen', {body: {postId}})),

  /** Hashtags starting with `q`, most used first. */
  hashtags: ({q, limit}: {q: string; limit?: number}, signal?: AbortSignal) =>
    contractData(api.GET('/api/v1/hashtags', {params: {query: {q: q || undefined, limit}}, signal})),
  hashtagPosts: (
    tag: string,
    {cursor, limit = FEED_PAGE_SIZE}: {cursor?: string | null; limit?: number},
    signal?: AbortSignal
  ) =>
    contractData(
      api.GET('/api/v1/hashtags/{tag}/posts', {
        params: {path: {tag}, query: {cursor: cursor || undefined, limit}},
        signal
      })
    ),
  /** The reader's saved posts, most recently saved first (Alpheratz). */
  saved: (
    {cursor, limit = FEED_PAGE_SIZE}: {cursor?: string | null; limit?: number},
    signal?: AbortSignal
  ) =>
    contractData(
      api.GET('/api/v1/me/saved-posts', {
        params: {query: {cursor: cursor || undefined, limit}},
        signal
      })
    )
};

/**
 * Which feed: the home feed, a group's posts, a hashtag's, or the reader's saved posts (in the
 * order they were saved, not the order they were written).
 */
export type FeedSource =
  | {kind: 'home'}
  | {kind: 'group'; groupId: string}
  | {kind: 'hashtag'; tag: string}
  | {kind: 'saved'};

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
  all: ['posts'] as const,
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
    case 'saved':
      return ['feed', 'saved'];
  }
}

/** The feed a key from `feedKey` names, or null for any other key. */
export function feedSourceOf(key: QueryKey): FeedSource | null {
  if (key[0] !== 'feed') return null;
  if (key[1] === 'home' && key.length === 2) return {kind: 'home'};
  if (key[1] === 'group' && typeof key[2] === 'string') return {kind: 'group', groupId: key[2]};
  if (key[1] === 'hashtag' && typeof key[2] === 'string') return {kind: 'hashtag', tag: key[2]};
  if (key[1] === 'saved' && key.length === 2) return {kind: 'saved'};
  return null;
}

function fetchFeedPage(
  source: FeedSource,
  cursor: string | null,
  signal?: AbortSignal
): Promise<FeedPageData> {
  switch (source.kind) {
    case 'home':
      return postsApi.feed({cursor}, signal);
    case 'group':
      return postsApi.groupPosts(source.groupId, {cursor}, signal);
    case 'hashtag':
      return postsApi.hashtagPosts(source.tag, {cursor}, signal);
    case 'saved':
      return postsApi.saved({cursor}, signal);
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
 * The reader's saved posts (Alpheratz), a page at a time, as a feed: edits, deletions and live
 * updates reach them like any feed's. Asked for again each time the page opens, since they may
 * have saved posts elsewhere, but not while it's open, so nothing moves under the reader.
 */
export const savedPostsQuery = {...feedQuery({kind: 'saved'}), staleTime: 0};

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
 * The posts in `latest` (the newest page, just fetched) that the feed's first page doesn't show
 * (pinned or not) and that are newer than its oldest post, newest first. Posts that were deleted,
 * or that only moved onto the newest page because others were deleted, don't count; nor do the
 * reader's own (`readerId`), which aren't news to them.
 */
export function unseenPosts(
  firstPage: Pick<FeedPageData, 'items' | 'pinned'>,
  latest: readonly Post[],
  readerId?: string
): Post[] {
  const shown = new Set([...(firstPage.pinned ?? []), ...firstPage.items].map(post => post.id));
  const oldest = firstPage.items.at(-1)?.id;
  return latest.filter(
    post =>
      !shown.has(post.id) &&
      post.author.id !== readerId &&
      (oldest === undefined || isNewer(post.id, oldest))
  );
}

/** Whether `latest` has posts the feed doesn't show yet (see `unseenPosts`). */
export function hasUnseenPosts(
  firstPage: Pick<FeedPageData, 'items' | 'pinned'>,
  latest: readonly Post[],
  readerId?: string
): boolean {
  return unseenPosts(firstPage, latest, readerId).length > 0;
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
  return {
    ...page,
    items: change(page.items),
    ...(page.pinned ? {pinned: change(page.pinned)} : {})
  };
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
  // Back among the other posts.
  return placeById(without, post);
}

/** Lists `post` in its place by ID (feeds are newest first), if that place has been loaded. */
function placeById(data: FeedData, post: Post): FeedData {
  const lastIndex = data.pages.length - 1;
  let placed = false;
  return mapPages(data, (page, index) => {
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

/**
 * Takes a deleted post out of every cached feed, and forgets it. With `refetchShown`, a page that
 * shows the post by itself asks for it again instead, and so finds out it has gone (someone else
 * deleted it).
 */
export function forgetPost(
  queryClient: QueryClient,
  postId: string,
  {refetchShown = false}: {refetchShown?: boolean} = {}
): void {
  const without = (posts: Post[]) => posts.filter(post => post.id !== postId);
  updateFeeds(queryClient, data => mapPages(data, page => mapPosts(page, without)));
  updateLatest(queryClient, page => mapPosts(page, without));
  const filters = {queryKey: postKeys.detail(postId), exact: true};
  const isShown = (queryClient.getQueryCache().find(filters)?.getObserversCount() ?? 0) > 0;
  if (refetchShown && isShown) void queryClient.invalidateQueries(filters);
  else queryClient.removeQueries(filters);
}

/**
 * Brings the posts a cached feed lists up to date: asks for each page it has loaded again (from the
 * same cursors) and puts each post's fresh copy in its place. Posts are neither added, moved nor
 * taken away, so nothing shifts under the reader; new posts are for the "New posts" button. For
 * catching up after realtime events were missed. Failures leave the feed as it was. `write` puts
 * the fresh posts in the cache (at once by default), e.g. over fetches already on their way.
 */
export async function refreshShownPosts(
  queryClient: QueryClient,
  key: QueryKey,
  {write = apply => apply()}: {write?: (apply: () => void) => unknown} = {}
): Promise<void> {
  const source = feedSourceOf(key);
  const data = queryClient.getQueryData<FeedData>(key);
  if (!source || !data) return;
  let pages: FeedPageData[];
  try {
    pages = await Promise.all(data.pageParams.map(cursor => fetchFeedPage(source, cursor)));
  } catch {
    return;
  }
  const fresh = new Map(
    pages.flatMap(page => [...(page.pinned ?? []), ...page.items]).map(post => [post.id, post])
  );
  const update = (posts: Post[]) => posts.map(post => fresh.get(post.id) ?? post);
  await write(() =>
    queryClient.setQueryData<FeedData>(
      key,
      current => current && mapPages(current, page => mapPosts(page, update))
    )
  );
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
  const applies = (key: QueryKey) =>
    key[1] === 'home' || (!stillReadable && (key[1] === 'hashtag' || key[1] === 'saved'));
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

/** IDs of posts this tab added to feeds itself (the reader's new posts), not fetched ones. */
const addedHere = new Set<string>();

/** Whether this tab put `post` in the feed itself, rather than fetching it. */
export function wasAddedHere(post: Pick<Post, 'id'>): boolean {
  return addedHere.has(post.id);
}

/**
 * Shows a post the reader just published in the home feed and its group's feed (whichever are
 * cached), in its place by ID: at the top, unless a later one was published first. Not if a
 * refetch already brought it in.
 */
export function showNewPost(queryClient: QueryClient, post: Post): void {
  addedHere.add(post.id);
  queryClient.setQueryData(postKeys.detail(post.id), post);
  updateFeeds(queryClient, (data, key) => {
    const isListed = data.pages.some(page => page.items.some(item => item.id === post.id));
    if (isListed || !(key[1] === 'home' || isGroupFeedOf(key, post.group.id))) return data;
    return placeById(data, post);
  });
}

/**
 * A fresh `Idempotency-Key`: 32 random hex digits. (Not `crypto.randomUUID`, which browsers only
 * offer on HTTPS pages, and a Beacon server may be reached over plain HTTP.)
 */
export function newIdempotencyKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}
