// A feed of posts without React: the home feed, a group's posts and a hashtag's posts. It pages,
// refreshes, ignores stale answers, keeps the "New since you last looked" divider in place, holds
// newer posts found in the background behind a "New posts" button, and applies the person's own
// changes (new, edited, pinned, deleted posts). Pure, so it can be unit-tested in Node.

import type { Post } from '@beacon/core';
import { isProblem, type ApiError } from './api';
import { patchPost, type PostPatch } from './events';
import { withLiveCounts, type LiveCounts } from './live/signals';

/**
 * How often a feed on screen checks for new posts while the realtime stream isn't live; while it is,
 * every five minutes, as a fallback (see useLivePollInterval).
 */
export const FEED_CHECK_INTERVAL_MS = 60_000;

export type FeedRequest = 'initial' | 'refresh' | 'load-more';

/** One page as the feeds return it; `pinned` (group feeds) and `seenPostId` (home) come on first pages. */
export interface FeedPageData {
  readonly items: readonly Post[];
  readonly nextCursor: string | null;
  readonly pinned?: readonly Post[];
  readonly seenPostId?: string | null;
}

export interface FeedState {
  /** Group feeds show pinned posts in their own section at the top. */
  readonly pinnedSection: boolean;
  readonly pinned: readonly Post[];
  /** Newest first. */
  readonly items: readonly Post[];
  readonly nextCursor: string | null;
  /**
   * Home feed: the person's marker from before the first page was loaded. Later pages carry the
   * marker as this app has since moved it, so only first pages set it, and the divider stays put.
   */
  readonly seenPostId: string | null;
  /**
   * The newest post the server has listed with nothing missing above it. The person's own new
   * posts go on top without it, so the home feed's marker never passes posts it hasn't loaded.
   */
  readonly newestFetchedId: string | null;
  /** True once a first page has arrived, so an empty feed can say so. */
  readonly loaded: boolean;
  readonly request: FeedRequest;
  readonly status: 'loading' | 'done' | 'error';
  readonly error: ApiError | null;
  /** Only the answer to this request is used; answers to earlier ones are stale. */
  readonly requestId: number;
  /** A newer first page found by a background check, shown when the person asks for it. */
  readonly pending: FeedPageData | null;
}

export type FeedAction =
  | { readonly type: 'start'; readonly request: FeedRequest; readonly requestId: number }
  | { readonly type: 'page'; readonly requestId: number; readonly page: FeedPageData }
  | { readonly type: 'failed'; readonly requestId: number; readonly error: ApiError }
  /** A first page fetched in the background (on focus, every minute). */
  | { readonly type: 'checked'; readonly page: FeedPageData }
  /** The person pressed "New posts". A new request ID, so a next page still loading is ignored. */
  | { readonly type: 'show-pending'; readonly requestId: number }
  | { readonly type: 'post-created'; readonly post: Post }
  | { readonly type: 'post-updated'; readonly post: Post }
  /** Part of a post's engagement changed: only those fields change, in the feed's own copy. */
  | { readonly type: 'post-patched'; readonly postId: string; readonly patch: PostPatch }
  | { readonly type: 'post-removed'; readonly postId: string }
  /** The person left a group: its posts leave the home and hashtag feeds. */
  | { readonly type: 'group-left'; readonly groupId: string }
  /** The realtime stream says a post's counts changed: wherever the feed lists it, they're set. */
  | { readonly type: 'post-live'; readonly postId: string; readonly counts: LiveCounts }
  /** Someone edited, pinned or unpinned a post: replaced where it is, so nothing moves. */
  | { readonly type: 'post-refreshed'; readonly post: Post }
  /** Someone deleted a post: it goes, from the posts waiting behind "New posts" too. */
  | { readonly type: 'post-deleted'; readonly postId: string };

export function initialFeedState(options: { readonly pinnedSection?: boolean } = {}): FeedState {
  return {
    pinnedSection: options.pinnedSection ?? false,
    pinned: [],
    items: [],
    nextCursor: null,
    seenPostId: null,
    newestFetchedId: null,
    loaded: false,
    request: 'initial',
    status: 'loading',
    error: null,
    requestId: 0,
    pending: null,
  };
}

export function feedReducer(state: FeedState, action: FeedAction): FeedState {
  switch (action.type) {
    case 'start':
      switch (action.request) {
        case 'initial':
          return { ...initialFeedState({ pinnedSection: state.pinnedSection }), requestId: action.requestId };
        case 'refresh':
          return { ...state, request: 'refresh', status: 'loading', error: null, requestId: action.requestId };
        case 'load-more':
          if (!canLoadMore(state) && !(state.status === 'error' && state.request === 'load-more')) return state;
          return { ...state, request: 'load-more', status: 'loading', error: null, requestId: action.requestId };
      }
      break;
    case 'page': {
      if (action.requestId !== state.requestId) return state;
      if (state.request === 'load-more') {
        const listed = new Set([...state.pinned, ...state.items].map((post) => post.id));
        const items = [...state.items, ...action.page.items.filter((post) => !listed.has(post.id))];
        return { ...state, items, nextCursor: action.page.nextCursor, status: 'done', error: null };
      }
      return { ...firstPage(state, action.page), status: 'done', error: null };
    }
    case 'failed':
      if (action.requestId !== state.requestId) return state;
      // No longer readable (the person left or was removed, or the group became secret): the posts
      // on screen go too, and the feed says why.
      if (isUnreadable(action.error)) {
        return { ...initialFeedState({ pinnedSection: state.pinnedSection }), requestId: state.requestId, status: 'error', error: action.error };
      }
      // Otherwise the feed stays as it was, so a failed refresh or next page doesn't empty it.
      return { ...state, status: 'error', error: action.error };
    case 'checked': {
      // A first page that is loading, or failed, will be replaced anyway.
      if (!state.loaded) return state;
      if (state.items.length === 0 && state.pinned.length === 0) return { ...firstPage(state, action.page), status: state.status };
      // Posts the page should list but doesn't have been deleted, or can no longer be read.
      const current = withoutPosts(state, missingFrom(action.page, state.newestFetchedId), missingPinned(action.page));
      if (hasUnseenPosts(current.items, action.page.items)) return { ...current, pending: action.page };
      // Nothing new: take edits to the posts on screen, but never move them. With a pinned section,
      // pinning or unpinning moves a post, so that waits for the next refresh. Nothing is missing
      // above the page's newest post (often the person's own), so the marker may reach it.
      const fresh = [...(action.page.pinned ?? []), ...action.page.items];
      const keepPinned = current.pinnedSection;
      return {
        ...current,
        pinned: refreshInPlace(current.pinned, fresh, keepPinned),
        items: refreshInPlace(current.items, fresh, keepPinned),
        newestFetchedId: action.page.items[0]?.id ?? current.newestFetchedId,
      };
    }
    case 'show-pending':
      if (state.pending === null) return state;
      return { ...firstPage(state, state.pending), request: 'refresh', status: 'done', error: null, requestId: action.requestId };
    // The person's own changes. A page held behind "New posts" would bring back what they just
    // changed, so it goes; the next check finds the new posts again.
    case 'post-created': {
      if (state.items.some((post) => post.id === action.post.id)) return state;
      return { ...state, items: [action.post, ...state.items], pending: null };
    }
    case 'post-updated':
      return { ...applyUpdate(state, action.post), pending: null };
    case 'post-patched':
      return applyPatch(state, action.postId, action.patch);
    case 'post-removed':
      return { ...withoutPosts(state, (post) => post.id === action.postId), pending: null };
    case 'group-left':
      return { ...withoutPosts(state, (post) => post.group.id === action.groupId), pending: null };
    // Others' changes, as the realtime stream tells them: nothing moves, and posts waiting stay waiting.
    case 'post-live':
      return changePost(state, action.postId, (post) => withLiveCounts(post, action.counts));
    case 'post-refreshed':
      return changePost(state, action.post.id, () => action.post);
    case 'post-deleted': {
      const leaves = (post: Post) => post.id === action.postId;
      const current = withoutPosts(state, leaves);
      const { pending } = current;
      if (pending === null || ![...pending.items, ...(pending.pinned ?? [])].some(leaves)) return current;
      const held: FeedPageData = { ...pending, items: pending.items.filter((post) => !leaves(post)), ...(pending.pinned === undefined ? {} : { pinned: pending.pinned.filter((post) => !leaves(post)) }) };
      const next = { ...current, pending: held };
      return pendingCount(next) > 0 ? next : { ...current, pending: null };
    }
  }
  return state;
}

/** The feed after a first page: what was on screen is replaced. */
function firstPage(state: FeedState, page: FeedPageData): FeedState {
  const pinned = state.pinnedSection ? (page.pinned ?? []) : [];
  const pinnedIds = new Set(pinned.map((post) => post.id));
  return {
    ...state,
    pinned,
    items: page.items.filter((post) => !pinnedIds.has(post.id)),
    nextCursor: page.nextCursor,
    seenPostId: page.seenPostId ?? null,
    newestFetchedId: page.items[0]?.id ?? null,
    loaded: true,
    pending: null,
  };
}

/**
 * The feed without some posts (`leavesPinned` for the pinned section, if it differs). The newest
 * fetched post, if it goes, hands over to the next older one.
 */
function withoutPosts(state: FeedState, leaves: (post: Post) => boolean, leavesPinned: (post: Post) => boolean = leaves): FeedState {
  if (!state.items.some(leaves) && !state.pinned.some(leavesPinned)) return state;
  const items = state.items.filter((post) => !leaves(post));
  const newest = state.newestFetchedId;
  return {
    ...state,
    pinned: state.pinned.filter((post) => !leavesPinned(post)),
    items,
    // The person's own new posts are newer than every fetched post, so they're skipped here.
    newestFetchedId: newest === null ? null : (items.find((post) => !isNewer(post.id, newest))?.id ?? null),
  };
}

/** Patches the post wherever the feed has it, the page held behind "New posts" included; a feed without it stays as it was. */
function applyPatch(state: FeedState, postId: string, patch: PostPatch): FeedState {
  return changePost(state, postId, (post) => patchPost(post, patch));
}

/**
 * Changes the post in place wherever the feed has it, the page held behind "New posts" included. A
 * feed without it, or a change that returns the same post, leaves the feed as it was.
 */
function changePost(state: FeedState, postId: string, change: (post: Post) => Post): FeedState {
  let changed = false;
  const changeIn = (list: readonly Post[]) => {
    if (!list.some((post) => post.id === postId)) return list;
    const next = list.map((post) => {
      if (post.id !== postId) return post;
      const updated = change(post);
      if (updated !== post) changed = true;
      return updated;
    });
    return changed ? next : list;
  };
  const items = changeIn(state.items);
  const pinned = changeIn(state.pinned);
  const { pending } = state;
  const held =
    pending === null ? null : { ...pending, items: changeIn(pending.items), ...(pending.pinned === undefined ? {} : { pinned: changeIn(pending.pinned) }) };
  return changed ? { ...state, items, pinned, pending: held } : state;
}

function applyUpdate(state: FeedState, post: Post): FeedState {
  const replace = (list: readonly Post[]) => list.map((existing) => (existing.id === post.id ? post : existing));
  if (!state.pinnedSection) return { ...state, items: replace(state.items) };
  const wasPinned = state.pinned.some((existing) => existing.id === post.id);
  const wasListed = wasPinned || state.items.some((existing) => existing.id === post.id);
  if (!wasListed) return state;
  if (post.pinned) {
    // Most recently pinned first.
    const pinned = wasPinned ? replace(state.pinned) : [post, ...state.pinned];
    return { ...state, pinned, items: state.items.filter((existing) => existing.id !== post.id) };
  }
  const pinned = state.pinned.filter((existing) => existing.id !== post.id);
  if (!wasPinned) return { ...state, pinned, items: replace(state.items) };
  // Unpinned: back among the other posts in date order, if it falls within the pages loaded so far.
  // An older post comes back with the page it belongs to.
  const last = state.items[state.items.length - 1];
  if (state.nextCursor !== null && last !== undefined && !isNewer(post.id, last.id)) return { ...state, pinned };
  const index = state.items.findIndex((existing) => isNewer(post.id, existing.id));
  const items = index === -1 ? [...state.items, post] : [...state.items.slice(0, index), post, ...state.items.slice(index)];
  return { ...state, pinned, items };
}

/**
 * Posts a fresh first page would list but doesn't: those from its newest post down to its oldest,
 * or down to the end when it's the last page. A post that moved between pinned and the rest is
 * still listed. The person's own posts since the server last listed the feed are left alone, since
 * a page fetched before them can't have them.
 */
export function missingFrom(page: FeedPageData, newestFetchedId: string | null): (post: Post) => boolean {
  const listed = new Set([...(page.pinned ?? []), ...page.items].map((post) => post.id));
  const oldest = page.items[page.items.length - 1];
  return (post) => {
    if (listed.has(post.id)) return false;
    if (newestFetchedId !== null && isNewer(post.id, newestFetchedId)) return false;
    if (page.nextCursor === null) return true;
    return oldest !== undefined && !isNewer(oldest.id, post.id);
  };
}

/**
 * Pinned posts a fresh first page no longer has. A first page lists every pinned post, so one that's
 * missing has gone, whatever its date, unless it's among the page's posts (unpinned meanwhile: it
 * waits for the next refresh to move).
 */
export function missingPinned(page: FeedPageData): (post: Post) => boolean {
  const listed = new Set([...(page.pinned ?? []), ...page.items].map((post) => post.id));
  return (post) => !listed.has(post.id);
}

/**
 * Beacon's answer when a feed can no longer be read: `forbidden` (a closed group) or `not_found`
 * (secret). The same statuses from anything else (a proxy, a maintenance page) are treated like any
 * other failure, which keeps the feed.
 */
export function isUnreadable(error: ApiError): boolean {
  return isProblem(error, 'forbidden') || isProblem(error, 'not_found');
}

/**
 * What pulling the feed down does: a loaded feed refreshes; a first load that failed is tried again
 * (Home's pinned announcements sit above its error, and pulling checks them too); nothing while the
 * first page is loading.
 */
export function pullToRefresh(state: FeedState): 'refresh' | 'retry' | null {
  if (state.loaded) return 'refresh';
  return state.status === 'error' ? 'retry' : null;
}

/** How many posts "New posts" would add: those in the held page that aren't listed yet. */
export function pendingCount(state: FeedState): number {
  if (state.pending === null) return 0;
  const listed = new Set([...state.pinned, ...state.items].map((post) => post.id));
  return [...(state.pending.pinned ?? []), ...state.pending.items].filter((post) => !listed.has(post.id)).length;
}

/** The "N new posts" notice over a feed while a check has found posts it doesn't show. */
export interface NewPostsNotice {
  readonly count: number;
  /** "3 new posts"; "20+ new posts" when a whole page of them came with more beyond. */
  readonly label: string;
  /**
   * Read out once when it appears. The button is drawn over the list, so screen readers reach it
   * after the list's rows; this says it's there, how many posts it adds, and where to find it.
   */
  readonly announcement: string;
  readonly hint: string;
}

export function newPostsNotice(state: FeedState): NewPostsNotice | null {
  const count = pendingCount(state);
  const { pending } = state;
  if (pending === null || count === 0) return null;
  const listed = new Set([...state.pinned, ...state.items].map((post) => post.id));
  const newItems = pending.items.filter((post) => !listed.has(post.id)).length;
  // A whole page of them, with more beyond: there may be more than the page holds.
  const isPageFull = pending.nextCursor !== null && pending.items.length > 0 && newItems === pending.items.length;
  const posts = count === 1 ? '1 new post' : `${count.toLocaleString('en-GB')} new posts`;
  const them = count === 1 ? 'it' : 'them';
  return {
    count,
    label: isPageFull ? `${count.toLocaleString('en-GB')}+ new posts` : posts,
    announcement: `${isPageFull ? `${count.toLocaleString('en-GB')} or more new posts are` : count === 1 ? '1 new post is' : `${posts} are`} available. The button at the top of the feed shows ${them}.`,
    hint: `Shows ${them} at the top of the feed`,
  };
}

/**
 * After "N new posts" was pressed: the first post, past any pinned ones, that wasn't shown before
 * (`shownBefore`), for screen readers to move to. Null when there's none.
 */
export function firstNewPostId(shownBefore: ReadonlySet<string>, state: FeedState): string | null {
  return state.items.find((post) => !shownBefore.has(post.id))?.id ?? null;
}

/** True when the list can ask for its next page. */
export function canLoadMore(state: FeedState): boolean {
  return state.status === 'done' && state.nextCursor !== null;
}

/**
 * True when `a` is a newer post than `b`. Post IDs are UUIDv7, which sort by creation time, and
 * feeds are ordered by them.
 */
export function isNewer(a: string, b: string): boolean {
  return a.toLowerCase() > b.toLowerCase();
}

/**
 * True when a fresh first page has posts the list is missing within the range it shows: new posts,
 * including ones written just before the person's own post that was put at the top.
 */
export function hasUnseenPosts(current: readonly Post[], fresh: readonly Post[]): boolean {
  if (fresh.length === 0) return false;
  const oldest = current[current.length - 1];
  if (oldest === undefined) return true;
  const listed = new Set(current.map((post) => post.id));
  return fresh.some((post) => !listed.has(post.id) && isNewer(post.id, oldest.id));
}

/**
 * Replaces posts with fresher copies of themselves, keeping the list's order and length. With
 * `keepPinned`, copies whose pinned state changed are skipped, because that would move them.
 */
export function refreshInPlace(current: readonly Post[], fresh: readonly Post[], keepPinned = false): readonly Post[] {
  if (fresh.length === 0) return current;
  const byId = new Map(fresh.map((post) => [post.id, post]));
  let changed = false;
  const next = current.map((post) => {
    const update = byId.get(post.id);
    if (update === undefined || update === post || (keepPinned && update.pinned !== post.pinned)) return post;
    changed = true;
    return update;
  });
  return changed ? next : current;
}

/**
 * Where "New since you last looked" goes: above the first post at or below the marker (the
 * contract's rule). Null without a marker, when nothing is new (the first post is already seen),
 * or when no loaded post is old enough yet; it appears once a later page reaches the marker.
 */
export function unreadDividerIndex(items: readonly Pick<Post, 'id'>[], seenPostId: string | null): number | null {
  if (seenPostId === null) return null;
  const index = items.findIndex((post) => !isNewer(post.id, seenPostId));
  return index > 0 ? index : null;
}

export type FeedRow =
  | { readonly kind: 'post'; readonly key: string; readonly post: Post; readonly section: 'pinned' | 'latest' }
  | { readonly kind: 'divider'; readonly key: 'divider:new' };

/**
 * The divider's place among the posts. The person's own new posts at the top (newer than anything
 * the server has listed) are left out, so it never sits right under what they just wrote.
 */
function dividerIndex(state: FeedState): number | null {
  const newest = state.newestFetchedId;
  if (newest === null) return null;
  const firstFetched = state.items.findIndex((post) => !isNewer(post.id, newest));
  if (firstFetched === -1) return null;
  const index = unreadDividerIndex(state.items.slice(firstFetched), state.seenPostId);
  return index === null ? null : firstFetched + index;
}

/** The rows a feed list shows: pinned posts first (group feeds), then the rest with the divider. */
export function feedRows(state: FeedState): FeedRow[] {
  const rows: FeedRow[] = state.pinned.map((post) => ({ kind: 'post', key: `pinned:${post.id}`, post, section: 'pinned' }));
  const divider = dividerIndex(state);
  state.items.forEach((post, index) => {
    if (index === divider) rows.push({ kind: 'divider', key: 'divider:new' });
    rows.push({ kind: 'post', key: `post:${post.id}`, post, section: 'latest' });
  });
  return rows;
}

/**
 * The marker to send with `POST /feed/seen` once the newest post has been shown: only when it is
 * newer than the server's marker and than anything already sent.
 */
export function seenMarkerToSend(newestShown: string | null, alreadySent: string | null, serverMarker: string | null): string | null {
  if (newestShown === null) return null;
  if (alreadySent !== null && !isNewer(newestShown, alreadySent)) return null;
  if (serverMarker !== null && !isNewer(newestShown, serverMarker)) return null;
  return newestShown;
}
