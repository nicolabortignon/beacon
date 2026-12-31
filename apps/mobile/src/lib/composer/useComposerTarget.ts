// Where the composer posts, and whether the person may: the group it was opened for, a group picked
// from their groups, or the post being edited, as the server says. Each load replaces the one before,
// so an answer to an earlier choice never lands after a later one.

import type { GroupRef, GroupSummary, Post } from '@beacon/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiClient, ApiError } from '../api';
import { postingBlockedReason } from '../groups';
import { getGroup, getPost, listGroupsToPostIn } from '../groupsApi';

export type ComposerTarget =
  | { readonly kind: 'loading' }
  /** Opened from Home: the person picks one of their groups. */
  | { readonly kind: 'choose' }
  | { readonly kind: 'ready'; readonly group: GroupRef; readonly allowed: boolean; readonly notAllowed: string | null }
  | { readonly kind: 'error'; readonly error: ApiError };

export interface ComposerTargetOptions {
  readonly api: ApiClient;
  /** Editing this post. */
  readonly postId: string | null;
  /** Writing in this group, with no picker. */
  readonly groupId: string | null;
  /** The post being edited, once it has loaded. */
  readonly onPostLoaded: (post: Post) => void;
}

export interface ComposerTargetState {
  readonly target: ComposerTarget;
  /**
   * The groups to pick from, null while loading or without a picker: those the person can post in
   * (`viewerCanPost`), or, from a server that doesn't say, every group that isn't archived.
   */
  readonly myGroups: readonly GroupSummary[] | null;
  /** Loads everything again, e.g. "Try again". */
  readonly start: () => void;
  readonly chooseGroup: (groupId: string) => void;
}

export function useComposerTarget({ api, postId, groupId, onPostLoaded }: ComposerTargetOptions): ComposerTargetState {
  const [target, setTarget] = useState<ComposerTarget>(() => (postId === null && groupId === null ? { kind: 'choose' } : { kind: 'loading' }));
  const [myGroups, setMyGroups] = useState<readonly GroupSummary[] | null>(null);
  // Picks from a list that said where the person may post need no request of their own.
  const postable = useRef<ReadonlyMap<string, GroupSummary>>(new Map());
  const loading = useRef<AbortController | null>(null);
  const listing = useRef<AbortController | null>(null);
  const postLoaded = useRef(onPostLoaded);
  useEffect(() => {
    postLoaded.current = onPostLoaded;
  });

  /** Starts a load that replaces the one before: its answer is dropped. */
  const begin = useCallback(() => {
    loading.current?.abort();
    const controller = new AbortController();
    loading.current = controller;
    setTarget({ kind: 'loading' });
    return controller.signal;
  }, []);

  const chooseGroup = useCallback(
    async (id: string) => {
      const listed = postable.current.get(id);
      if (listed !== undefined) {
        loading.current?.abort();
        setTarget({ kind: 'ready', group: { id: listed.id, name: listed.name, privacy: listed.privacy }, allowed: true, notAllowed: null });
        return;
      }
      const signal = begin();
      const result = await getGroup(api, id, signal);
      if (signal.aborted) return;
      if (!result.ok) {
        setTarget({ kind: 'error', error: result.error });
        return;
      }
      const group = result.data;
      setTarget({
        kind: 'ready',
        group: { id: group.id, name: group.name, privacy: group.privacy },
        allowed: group.viewer.canPost,
        notAllowed: postingBlockedReason(group),
      });
    },
    [api, begin],
  );

  const loadPost = useCallback(
    async (id: string) => {
      const signal = begin();
      const result = await getPost(api, id, signal);
      if (signal.aborted) return;
      if (!result.ok) {
        setTarget({ kind: 'error', error: result.error });
        return;
      }
      const post = result.data;
      postLoaded.current(post);
      setTarget({ kind: 'ready', group: post.group, allowed: post.viewer.canEdit, notAllowed: post.viewer.canEdit ? null : 'You can’t edit this post.' });
    },
    [api, begin],
  );

  const loadMyGroups = useCallback(async () => {
    listing.current?.abort();
    const controller = new AbortController();
    listing.current = controller;
    const result = await listGroupsToPostIn(api, controller.signal);
    if (controller.signal.aborted) return;
    if (!result.ok) {
      setTarget({ kind: 'error', error: result.error });
      return;
    }
    const { items, canPostKnown } = result.data;
    // Archived groups take no posts. Without viewerCanPost, each pick asks the server instead.
    const groups = items.filter((group) => group.archivedAt === null && (!canPostKnown || group.viewerCanPost));
    postable.current = new Map(canPostKnown ? groups.map((group) => [group.id, group]) : []);
    setMyGroups(groups);
  }, [api]);

  const start = useCallback(() => {
    if (postId !== null) loadPost(postId);
    else if (groupId !== null) chooseGroup(groupId);
    else {
      loading.current?.abort();
      setTarget({ kind: 'choose' });
      loadMyGroups();
    }
  }, [postId, groupId, loadPost, chooseGroup, loadMyGroups]);

  useEffect(() => {
    start();
    return () => {
      loading.current?.abort();
      listing.current?.abort();
    };
  }, [start]);

  return { target, myGroups, start, chooseGroup };
}
