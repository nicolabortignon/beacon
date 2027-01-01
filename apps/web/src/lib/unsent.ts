import {ApiError} from '@beacon/api';
import {
  type Attachment,
  type CreatePostRequest,
  type GroupRef,
  IDEMPOTENCY_KEY_HEADER,
  type PollInput,
  type Post,
  type SessionResponse,
  type UserSummary
} from '@beacon/core';
import {notifyManager, type QueryClient, useQuery, useQueryClient} from '@tanstack/react-query';
import {
  isSameUnsentPoll,
  isUnsentPoll,
  pollInputAt,
  type UnsentPoll
} from '../composer/poll/pollDraft';
import {errorMessage} from './errors';
import {formatWait} from './format';
import {problemOf} from './http';
import {type FeedSource, newIdempotencyKey, postsApi, showNewPost} from './posts';
import {sendAsMutation} from './sendAsMutation';
import {sessionQueryKey} from './session';
import {toast} from './toast';

/**
 * A post the reader wrote that the server hasn't published: being sent, or refused. Unsent posts
 * live in the query cache rather than in the composer, so a refused post keeps its text whatever
 * the reader does next (writing another post, leaving the page) until they send or discard it.
 */
export interface UnsentPost {
  /** Local only, never sent: `unsent:` and random digits. */
  id: string;
  group: GroupRef;
  author: UserSummary;
  body: string;
  /** Its attachments, uploaded already, with their descriptions, in order. */
  attachments?: Attachment[];
  /** `false` when the author turned off the preview of its first link. */
  linkPreview?: boolean;
  createdAt: string;
  /**
   * Sent with each attempt, so a retry after a lost answer can't publish the post twice. It
   * belongs to this text in this group: changed text gets a new one.
   */
  idempotencyKey: string;
  status: 'sending' | 'failed';
  /** Why it wasn't published, once it failed. */
  error: string | null;
  /**
   * Whether any try with `idempotencyKey` may have published it after all, though it failed: no
   * answer came, or the server ran into a problem. A refusal since doesn't clear it, since it only
   * says that try wasn't published. Sending the same text again is safe (same key); changed text
   * could then make a second post.
   */
  maybePosted: boolean;
  /** The post's poll, its closing as chosen (a preset counts from each send), or none. */
  poll?: UnsentPoll | null;
  /**
   * The poll's closing time as sent with `idempotencyKey`. Sending with that key again, because
   * the last try may have been published, must send the same poll, or the server takes it for a
   * different post.
   */
  pollClosesAt?: string | null;
}

/** A version of an unsent post, as edited: its text and poll. */
export interface UnsentVersion {
  body: string;
  poll: UnsentPoll | null;
}

/** Where unsent posts are cached. The query client keeps them until sign-out (`gcTime`). */
export const unsentPostsKey = ['unsent-posts'] as const;

function readUnsent(queryClient: QueryClient): UnsentPost[] {
  return queryClient.getQueryData<UnsentPost[]>(unsentPostsKey) ?? [];
}

function updateUnsent(queryClient: QueryClient, change: (posts: UnsentPost[]) => UnsentPost[]) {
  queryClient.setQueryData<UnsentPost[]>(unsentPostsKey, posts => change(posts ?? []));
}

function patchUnsent(queryClient: QueryClient, id: string, patch: Partial<UnsentPost>) {
  updateUnsent(queryClient, posts =>
    posts.map(post => (post.id === id ? {...post, ...patch} : post))
  );
}

/** The reader's unsent posts that belong in `source` (newest first): none in hashtag feeds. */
export function useUnsentPosts(source: FeedSource): UnsentPost[] {
  const queryClient = useQueryClient();
  const {data} = useQuery({
    queryKey: unsentPostsKey,
    queryFn: () => readUnsent(queryClient),
    initialData: [] as UnsentPost[],
    staleTime: Infinity,
    gcTime: Infinity
  });
  if (source.kind === 'hashtag') return [];
  return source.kind === 'group' ? data.filter(post => post.group.id === source.groupId) : data;
}

/** Whether a failed try may have published the post anyway: no answer, or a server error. */
function mayHaveBeenPosted(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status >= 500;
}

/**
 * Whether sending `body` in place of a failed post risks two posts: its last try may have been
 * published after all, and changed text goes with a new key.
 */
export function risksTwoPosts(unsent: UnsentPost, version: UnsentVersion): boolean {
  return unsent.maybePosted && isChanged(unsent, version);
}

/** Whether `version` would send another post than `unsent` did: other text, or another poll. */
function isChanged(unsent: UnsentPost, version: UnsentVersion): boolean {
  return (
    stored(version.body) !== stored(unsent.body) ||
    !isSameUnsentPoll(version.poll, unsent.poll ?? null)
  );
}

/** The poll `unsent` sends with its key: as first sent with it, else counted from now. */
function pollRequest(unsent: UnsentPost): PollInput | undefined {
  if (!unsent.poll) return undefined;
  const poll = pollInputAt(unsent.poll);
  return unsent.pollClosesAt === undefined ? poll : {...poll, closesAt: unsent.pollClosesAt};
}

/** The server refused the key because it was used for different text or another group. */
function isReusedKey(error: unknown): boolean {
  const problem = problemOf(error);
  return problem?.status === 422 && IDEMPOTENCY_KEY_HEADER in problem.fieldErrors;
}

/**
 * Unicode White_Space, which the server's trim (Rust's) takes from both ends: next line (U+0085)
 * included, unlike JavaScript's `trim()`, and the byte order mark (U+FEFF) left, also unlike it.
 */
const WHITE_SPACE = /[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;

/** The body as the server stores it: with `\n` line endings, trimmed as the server trims. */
function stored(body: string): string {
  const text = body.replace(/\r\n?/g, '\n');
  // A loop rather than a regular expression, which would take quadratic time over long runs of
  // spaces inside the text.
  let start = 0;
  let end = text.length;
  while (start < end && WHITE_SPACE.test(text.charAt(start))) start++;
  while (end > start && WHITE_SPACE.test(text.charAt(end - 1))) end--;
  return text.slice(start, end);
}

/** The start of `body`, for a message. */
function excerpt(body: string): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  return [...flat].length > 60 ? `${[...flat].slice(0, 60).join('')}…` : flat;
}

/**
 * What to send for `unsent`, with `poll` as it goes with this try's key (see pollRequest). Fields
 * it doesn't have are left out (the server refuses nulls). A post has attachments or a poll, never
 * both: the composer offers one or the other.
 */
function createRequestOf(unsent: UnsentPost, poll: PollInput | undefined): CreatePostRequest {
  return {
    body: unsent.body,
    ...(unsent.attachments?.length
      ? {
          attachments: unsent.attachments.map(({id, kind, altText}) =>
            kind === 'image' ? {id, altText} : {id}
          )
        }
      : {}),
    ...(unsent.linkPreview === undefined ? {} : {linkPreview: unsent.linkPreview}),
    ...(poll ? {poll} : {})
  };
}

/**
 * Why the server refused a new post, for the reader: what it said about the body, else about the
 * attachments, else about the poll.
 */
function refusal(error: unknown): string {
  const problem = problemOf(error);
  if (problem?.code === 'rate_limited') {
    return `You’re posting quickly. Try again ${formatWait(problem.retryAfterSeconds)}.`;
  }
  const fields = Object.entries(problem?.fieldErrors ?? {});
  const field =
    problem?.fieldErrors.body ??
    fields.find(([name]) => name.startsWith('attachments'))?.[1] ??
    fields.find(([name]) => name.startsWith('poll'))?.[1];
  if (problem?.code === 'validation_failed' && field) return field;
  return errorMessage(error, {
    group_archived: 'The group has been archived, so nobody can post in it.',
    forbidden: 'You can’t post in this group.',
    not_found: 'This group isn’t available any more.'
  });
}

/**
 * Whether its author is still the one signed in. If not (they signed out, or someone else signed
 * in while it was being sent), nothing of the post may reach the query cache or a toast: they're
 * someone else's now.
 */
function isStillTheirs(queryClient: QueryClient, unsent: UnsentPost): boolean {
  return queryClient.getQueryData<SessionResponse>(sessionQueryKey)?.user.id === unsent.author.id;
}

/**
 * Sends `unsent` and settles it: once published, the post replaces it in the feeds; otherwise it
 * stays, marked as failed, with the reason. A toast says which, either way. Resolves with the
 * published post, or null. It's sent as a mutation of the query client, so a 401 signs out.
 */
async function deliver(queryClient: QueryClient, unsent: UnsentPost): Promise<Post | null> {
  let key = unsent.idempotencyKey;
  const create = (request: CreatePostRequest, withKey: string) =>
    sendAsMutation(queryClient, () => postsApi.create(unsent.group.id, request, withKey));
  try {
    let post: Post;
    try {
      post = await create(createRequestOf(unsent, pollRequest(unsent)), key);
    } catch (error) {
      if (!isReusedKey(error) || !isStillTheirs(queryClient, unsent)) throw error;
      // Once, with a fresh key, which this text keeps from now on; a preset closing time counts
      // from now with it.
      key = newIdempotencyKey();
      const fresh = unsent.poll ? pollInputAt(unsent.poll) : undefined;
      patchUnsent(queryClient, unsent.id, {idempotencyKey: key, pollClosesAt: fresh?.closesAt ?? null});
      post = await create(createRequestOf(unsent, fresh), key);
    }
    if (!isStillTheirs(queryClient, unsent)) return null;
    if (post.group.id !== unsent.group.id || stored(post.body) !== stored(unsent.body)) {
      // The server answered with a post this key was used for before. That post exists, so it's
      // shown; this one keeps its text, and gets a key of its own.
      notifyManager.batch(() => {
        showNewPost(queryClient, post);
        patchUnsent(queryClient, unsent.id, {
          status: 'failed',
          error: 'Beacon answered with another post instead.',
          idempotencyKey: newIdempotencyKey(),
          maybePosted: false
        });
      });
      toast(
        'negative',
        `Your post in ${unsent.group.name} wasn’t published: Beacon answered with another ` +
          `post, “${excerpt(post.body)}”.`
      );
      return null;
    }
    notifyManager.batch(() => {
      updateUnsent(queryClient, posts => posts.filter(candidate => candidate.id !== unsent.id));
      showNewPost(queryClient, post);
    });
    toast('positive', `Posted in ${unsent.group.name}.`);
    return post;
  } catch (error) {
    if (!isStillTheirs(queryClient, unsent)) return null;
    const reason = refusal(error);
    patchUnsent(queryClient, unsent.id, {
      status: 'failed',
      error: reason,
      // Sticky for its key: a refusal only says this try wasn't posted, not an earlier one.
      maybePosted: (key === unsent.idempotencyKey && unsent.maybePosted) || mayHaveBeenPosted(error)
    });
    toast('negative', `Your post in ${unsent.group.name} wasn’t published. ${reason}`);
    return null;
  }
}

/**
 * Sends a new post with a key of its own. It shows in the feeds at once, as being sent, and stays
 * there if it isn't published.
 */
export function sendNewPost(
  queryClient: QueryClient,
  {
    group,
    author,
    body,
    attachments,
    linkPreview,
    poll = null
  }: {
    group: GroupRef;
    author: UserSummary;
    body: string;
    attachments?: Attachment[];
    linkPreview?: boolean;
    poll?: UnsentPoll | null;
  }
): Promise<Post | null> {
  const unsent: UnsentPost = {
    id: `unsent:${newIdempotencyKey()}`,
    group,
    author,
    body,
    ...(attachments?.length ? {attachments} : {}),
    ...(linkPreview === undefined ? {} : {linkPreview}),
    createdAt: new Date().toISOString(),
    idempotencyKey: newIdempotencyKey(),
    status: 'sending',
    error: null,
    maybePosted: false,
    poll,
    pollClosesAt: poll ? pollInputAt(poll).closesAt : null
  };
  updateUnsent(queryClient, posts => [unsent, ...posts]);
  return deliver(queryClient, unsent);
}

/**
 * Sends a failed post again, as the reader edited it if they did (`version`). Unchanged, it keeps
 * its key, so a post published after all isn't published twice; changed, it gets a new one. While
 * any try with the key may have been published, the poll goes exactly as it did then; otherwise
 * (only refusals, so nothing was published with the key) a preset closing time counts from now.
 */
export function retryUnsentPost(
  queryClient: QueryClient,
  id: string,
  version?: UnsentVersion
): Promise<Post | null> {
  const current = readUnsent(queryClient).find(post => post.id === id);
  if (!current) return Promise.resolve(null);
  const changed = version !== undefined && isChanged(current, version);
  const replay = !changed && current.maybePosted;
  const poll = changed ? version.poll : (current.poll ?? null);
  const next: UnsentPost = {
    ...current,
    body: changed ? version.body : current.body,
    poll,
    idempotencyKey: changed ? newIdempotencyKey() : current.idempotencyKey,
    pollClosesAt: replay ? current.pollClosesAt : poll ? pollInputAt(poll).closesAt : null,
    status: 'sending',
    error: null,
    // Carried into this try, so a refusal can't clear it (see deliver).
    maybePosted: replay
  };
  patchUnsent(queryClient, id, next);
  return deliver(queryClient, next);
}

/** Drops a failed post, at the reader's request. */
export function discardUnsentPost(queryClient: QueryClient, id: string): void {
  updateUnsent(queryClient, posts => posts.filter(post => post.id !== id));
}

// When a session ends without the reader signing out (it expired, or was revoked elsewhere), the
// query cache is cleared, and unsent posts with it. They're kept for this tab in session storage,
// with whose they are, until someone signs in: the same person gets them back, anyone else drops
// them. Signing out on purpose keeps nothing.

const KEPT_KEY = 'beacon.unsentPosts';

const UNSENT_ID = /^unsent:[0-9a-f]{32}$/;
const IDEMPOTENCY_KEY = /^[0-9a-f]{32}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const MEDIA_PATH = /^\/api\/v1\/media\/[^/?#\s]+\/(?:full|large|thumb)$/;

function isMediaPath(value: unknown, nullable: boolean): boolean {
  return (nullable && value === null) || (typeof value === 'string' && MEDIA_PATH.test(value));
}

/** Whether `value`, read back from storage, is an attachment as the server describes them. */
function isKeptAttachment(value: unknown): value is Attachment {
  if (!isRecord(value) || !isRecord(value.urls)) return false;
  return (
    typeof value.id === 'string' &&
    (value.kind === 'image' || value.kind === 'file') &&
    typeof value.name === 'string' &&
    typeof value.contentType === 'string' &&
    typeof value.size === 'number' &&
    (value.width === null || typeof value.width === 'number') &&
    (value.height === null || typeof value.height === 'number') &&
    typeof value.animated === 'boolean' &&
    (value.placeholder === null || typeof value.placeholder === 'string') &&
    typeof value.altText === 'string' &&
    isMediaPath(value.urls.full, false) &&
    isMediaPath(value.urls.large, true) &&
    isMediaPath(value.urls.thumb, true)
  );
}

/** Whether `value`, read back from storage, is an unsent post as this module writes them. */
function isUnsentPost(value: unknown): value is UnsentPost {
  if (!isRecord(value) || !isRecord(value.group) || !isRecord(value.author)) return false;
  return (
    typeof value.id === 'string' &&
    UNSENT_ID.test(value.id) &&
    typeof value.group.id === 'string' &&
    typeof value.group.name === 'string' &&
    typeof value.group.privacy === 'string' &&
    typeof value.author.id === 'string' &&
    typeof value.author.displayName === 'string' &&
    typeof value.body === 'string' &&
    (value.attachments === undefined ||
      (Array.isArray(value.attachments) && value.attachments.every(isKeptAttachment))) &&
    (value.linkPreview === undefined || typeof value.linkPreview === 'boolean') &&
    typeof value.createdAt === 'string' &&
    typeof value.idempotencyKey === 'string' &&
    IDEMPOTENCY_KEY.test(value.idempotencyKey) &&
    value.status === 'failed' &&
    typeof value.error === 'string' &&
    (value.maybePosted === undefined || typeof value.maybePosted === 'boolean') &&
    (value.poll === undefined || value.poll === null || isUnsentPoll(value.poll)) &&
    (value.pollClosesAt === undefined ||
      value.pollClosesAt === null ||
      typeof value.pollClosesAt === 'string')
  );
}

/**
 * Keeps `userId`'s unsent posts for this tab, as their session ends without them signing out. One
 * still being sent can't be followed any more: it's kept as not posted, with its key, so sending
 * it again can't publish it twice.
 */
export function keepUnsentPosts(queryClient: QueryClient, userId: string): void {
  const posts = readUnsent(queryClient).map(
    (post): UnsentPost =>
      post.status === 'sending'
        ? {
            ...post,
            status: 'failed',
            error: 'Your session ended before it was posted.',
            maybePosted: true
          }
        : post
  );
  if (posts.length === 0) return;
  try {
    sessionStorage.setItem(KEPT_KEY, JSON.stringify({userId, posts}));
  } catch {
    // Storage is full or turned off: there's nowhere to keep them.
  }
}

/**
 * As a session begins: gives `userId` back the unsent posts kept when their last session ended.
 * Posts kept for anyone else are dropped.
 */
export function restoreKeptUnsentPosts(queryClient: QueryClient, userId: string): void {
  let kept: unknown;
  try {
    const stored = sessionStorage.getItem(KEPT_KEY);
    if (stored === null) return;
    sessionStorage.removeItem(KEPT_KEY);
    kept = JSON.parse(stored);
  } catch {
    return;
  }
  if (!isRecord(kept) || kept.userId !== userId || !Array.isArray(kept.posts)) return;
  if (!kept.posts.every(isUnsentPost)) return;
  const restored = kept.posts.map(post => ({...post, maybePosted: post.maybePosted === true}));
  updateUnsent(queryClient, posts => [
    ...restored.filter(post => !posts.some(current => current.id === post.id)),
    ...posts
  ]);
}

/** Forgets any unsent posts kept for this tab: the reader signed out on purpose. */
export function dropKeptUnsentPosts(): void {
  try {
    sessionStorage.removeItem(KEPT_KEY);
  } catch {
    // Storage is turned off: nothing was kept.
  }
}
