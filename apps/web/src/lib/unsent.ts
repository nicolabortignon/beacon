import {type GroupRef, IDEMPOTENCY_KEY_HEADER, type Post, type UserSummary} from '@beacon/core';
import {notifyManager, type QueryClient, useQuery, useQueryClient} from '@tanstack/react-query';
import {errorMessage} from './errors';
import {formatWait} from './format';
import {problemOf} from './http';
import {type FeedSource, newIdempotencyKey, postsApi, showNewPost} from './posts';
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
  createdAt: string;
  /**
   * Sent with each attempt, so a retry after a lost answer can't publish the post twice. It
   * belongs to this text in this group: changed text gets a new one.
   */
  idempotencyKey: string;
  status: 'sending' | 'failed';
  /** Why it wasn't published, once it failed. */
  error: string | null;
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

/** The server refused the key because it was used for different text or another group. */
function isReusedKey(error: unknown): boolean {
  const problem = problemOf(error);
  return problem?.status === 422 && IDEMPOTENCY_KEY_HEADER in problem.fieldErrors;
}

/** The body as the server stores it: trimmed, with `\n` line endings. */
function stored(body: string): string {
  return body.replace(/\r\n?/g, '\n').trim();
}

/** The start of `body`, for a message. */
function excerpt(body: string): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  return [...flat].length > 60 ? `${[...flat].slice(0, 60).join('')}…` : flat;
}

/** Why the server refused a new post, for the reader. */
function refusal(error: unknown): string {
  const problem = problemOf(error);
  if (problem?.code === 'rate_limited') {
    return `You’re posting quickly. Try again ${formatWait(problem.retryAfterSeconds)}.`;
  }
  const body = problem?.fieldErrors.body;
  if (problem?.code === 'validation_failed' && body) return body;
  return errorMessage(error, {
    group_archived: 'The group has been archived, so nobody can post in it.',
    forbidden: 'You can’t post in this group.',
    not_found: 'This group isn’t available any more.'
  });
}

/**
 * Sends `unsent` and settles it: once published, the post replaces it in the feeds; otherwise it
 * stays, marked as failed, with the reason. A toast says which, either way. Resolves with the
 * published post, or null.
 */
async function deliver(queryClient: QueryClient, unsent: UnsentPost): Promise<Post | null> {
  let key = unsent.idempotencyKey;
  try {
    let post: Post;
    try {
      post = await postsApi.create(unsent.group.id, {body: unsent.body}, key);
    } catch (error) {
      if (!isReusedKey(error)) throw error;
      // Once, with a fresh key, which this text keeps from now on.
      key = newIdempotencyKey();
      patchUnsent(queryClient, unsent.id, {idempotencyKey: key});
      post = await postsApi.create(unsent.group.id, {body: unsent.body}, key);
    }
    if (post.group.id !== unsent.group.id || stored(post.body) !== stored(unsent.body)) {
      // The server answered with a post this key was used for before. That post exists, so it's
      // shown; this one keeps its text, and gets a key of its own.
      notifyManager.batch(() => {
        showNewPost(queryClient, post);
        patchUnsent(queryClient, unsent.id, {
          status: 'failed',
          error: 'Beacon answered with another post instead.',
          idempotencyKey: newIdempotencyKey()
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
    const reason = refusal(error);
    patchUnsent(queryClient, unsent.id, {status: 'failed', error: reason});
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
  {group, author, body}: {group: GroupRef; author: UserSummary; body: string}
): Promise<Post | null> {
  const unsent: UnsentPost = {
    id: `unsent:${newIdempotencyKey()}`,
    group,
    author,
    body,
    createdAt: new Date().toISOString(),
    idempotencyKey: newIdempotencyKey(),
    status: 'sending',
    error: null
  };
  updateUnsent(queryClient, posts => [unsent, ...posts]);
  return deliver(queryClient, unsent);
}

/**
 * Sends a failed post again, with `body` if the reader edited it. The same text keeps its key, so
 * a post that was published after all isn't published twice; changed text gets a new key.
 */
export function retryUnsentPost(
  queryClient: QueryClient,
  id: string,
  body?: string
): Promise<Post | null> {
  const current = readUnsent(queryClient).find(post => post.id === id);
  if (!current) return Promise.resolve(null);
  const changed = body !== undefined && stored(body) !== stored(current.body);
  const next: UnsentPost = {
    ...current,
    body: changed ? body : current.body,
    idempotencyKey: changed ? newIdempotencyKey() : current.idempotencyKey,
    status: 'sending',
    error: null
  };
  patchUnsent(queryClient, id, next);
  return deliver(queryClient, next);
}

/** Drops a failed post, at the reader's request. */
export function discardUnsentPost(queryClient: QueryClient, id: string): void {
  updateUnsent(queryClient, posts => posts.filter(post => post.id !== id));
}
