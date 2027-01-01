import type {QueryClient} from '@tanstack/react-query';
import type {ReactionTarget} from '../../lib/engagementApi';

// Changes the reader is making in this tab that haven't settled yet: comments being sent or
// deleted, reactions being changed. They show in the counts at once, as relative changes ("one
// more"), and put things right when the server answers. Realtime events carry counts as the server
// has them (absolute), so while one of these is on its way, live/routing.ts leaves the counts it
// touches alone, and looks again once it has settled.

/** What a local change touches. */
export const localChangeKeys = {
  /** A post's comments, and its comment count: comments being sent to it or deleted from it. */
  comments: (postId: string) => `comments:${postId}`,
  /** A post's or comment's reactions, being changed. */
  reaction: ({kind, id}: ReactionTarget) => `reaction:${kind}:${id}`
};

/** Per query client, so each test (and each signed-in session) starts afresh. */
const pending = new WeakMap<QueryClient, Map<string, Set<Promise<void>>>>();

/** Notes that `work` changes what `key` names until it settles, however it settles. */
export function trackLocalChange(queryClient: QueryClient, key: string, work: Promise<unknown>) {
  let byKey = pending.get(queryClient);
  if (!byKey) {
    byKey = new Map();
    pending.set(queryClient, byKey);
  }
  let changes = byKey.get(key);
  if (!changes) {
    changes = new Set();
    byKey.set(key, changes);
  }
  const settled = work.then(
    () => {},
    () => {}
  );
  changes.add(settled);
  const set = changes;
  const map = byKey;
  void settled.then(() => {
    set.delete(settled);
    if (set.size === 0 && map.get(key) === set) map.delete(key);
  });
}

/** Whether a change to what `key` names is on its way from this tab. */
export function hasLocalChange(queryClient: QueryClient, key: string): boolean {
  return (pending.get(queryClient)?.get(key)?.size ?? 0) > 0;
}

/** Resolves once no change to what `key` names is on its way, including any started meanwhile. */
export async function localChangesSettled(queryClient: QueryClient, key: string): Promise<void> {
  for (;;) {
    const changes = pending.get(queryClient)?.get(key);
    if (!changes || changes.size === 0) return;
    await Promise.all(changes);
  }
}
