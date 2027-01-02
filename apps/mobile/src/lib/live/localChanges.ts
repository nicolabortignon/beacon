// The reader's own changes while they're on their way to the server: comments being sent or deleted,
// and reactions being set. They change counts relatively ("one more"), while the realtime stream's
// events carry the server's counts, so while one is on its way the live routing leaves those counts
// to it, and brings them up to date once it has settled (see routing.ts). The web app does the same
// (apps/web/src/posts/engagement/localChanges.ts). Pure, so it can be unit-tested in Node.

export const localChangeKeys = {
  /** A comment being sent to the post, or one of its comments being deleted: its comment count. */
  comments: (postId: string) => `comments:${postId}`,
  /** The reader's reaction to a post or a comment being set or removed. */
  reaction: (kind: 'post' | 'comment', id: string) => `reaction:${kind}:${id}`,
  /** The reader is deleting this comment: it removes it, and counts it, itself. */
  deletingComment: (commentId: string) => `deleting:${commentId}`,
} as const;

export interface LocalChanges {
  /** A change to what `key` names has started. Call what it returns when it has settled (once is enough). */
  begin(key: string): () => void;
  /** Whether a change to what `key` names is on its way. */
  has(key: string): boolean;
  /** Resolves once no change to what `key` names is on its way (at once if none is). */
  settled(key: string): Promise<void>;
}

export function createLocalChanges(): LocalChanges {
  const counts = new Map<string, number>();
  const waiting = new Map<string, (() => void)[]>();

  const end = (key: string) => {
    const left = (counts.get(key) ?? 1) - 1;
    if (left > 0) {
      counts.set(key, left);
      return;
    }
    counts.delete(key);
    const resolvers = waiting.get(key) ?? [];
    waiting.delete(key);
    for (const resolve of resolvers) resolve();
  };

  return {
    begin(key) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        end(key);
      };
    },
    has: (key) => counts.has(key),
    settled(key) {
      if (!counts.has(key)) return Promise.resolve();
      return new Promise((resolve) => {
        waiting.set(key, [...(waiting.get(key) ?? []), resolve]);
      });
    },
  };
}

/** The app's one registry. */
export const localChanges: LocalChanges = createLocalChanges();
