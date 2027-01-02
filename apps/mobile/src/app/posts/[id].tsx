import type { Post } from '@beacon/core';
import { Button, ProgressCircle, useTheme } from '@beacon/ui-native';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { EmptyState } from '@/components/EmptyState';
import { ErrorNotice } from '@/components/ErrorNotice';
import { PostThread } from '@/components/engagement/PostThread';
import { usePostMenu } from '@/components/PostCard';
import { StackScroll } from '@/components/Screen';
import { isProblem, type ApiError } from '@/lib/api';
import { commentTargetFrom } from '@/lib/engagement/commentTarget';
import { appEvents, patchPost, postScreenActionFor } from '@/lib/events';
import { isUnreadable } from '@/lib/feed';
import { announce } from '@/lib/feedback';
import { LOCKED_POST_COPY } from '@/lib/groups';
import { getPost } from '@/lib/groupsApi';
import { useLiveSignal } from '@/lib/live/context';
import { postScreenLiveStep } from '@/lib/live/screens';
import { postHolders, withLiveCounts, type LiveCounts } from '@/lib/live/signals';
import { REMOVED_POST_COPY, isRemovedByModerator } from '@/lib/moderation';
import { useApi } from '@/lib/session';
import { useNow } from '@/lib/useNow';

type PostState =
  | { readonly status: 'loading' }
  | { readonly status: 'loaded'; readonly post: Post }
  | { readonly status: 'error'; readonly error: ApiError }
  | { readonly status: 'deleted' };

/**
 * One post (`GET /posts/{id}`) and its comments, for links to a post. `comment=1` opens it to comment;
 * `commentId` (with `replyId` for a reply in that comment's thread) shows a comment, as notifications do.
 * Others' changes arrive as the realtime stream tells them: counts, edits, and its deletion.
 */
export default function PostScreen() {
  const { id, comment, commentId, replyId } = useLocalSearchParams<{ id: string; comment?: string; commentId?: string; replyId?: string }>();
  const target = useMemo(() => commentTargetFrom({ commentId, replyId }), [commentId, replyId]);
  const api = useApi();
  const router = useRouter();
  const navigation = useNavigation();
  const { spacing } = useTheme();
  const now = useNow();
  const openMenu = usePostMenu();
  const [state, setState] = useState<PostState>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  // The post while it's shown, for the live routing.
  const loaded = useRef<Post | undefined>(undefined);
  useEffect(() => {
    loaded.current = state.status === 'loaded' ? state.post : undefined;
  });
  // Live counts that arrive while the post is loading are set again on the answer, which may be older.
  const countsDuringLoad = useRef(new Set<LiveCounts[]>());

  // One load at a time: a newer one calls off the older, so answers can't land out of order.
  const loading = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    loading.current?.abort();
    const controller = new AbortController();
    loading.current = controller;
    const during: LiveCounts[] = [];
    countsDuringLoad.current.add(during);
    const result = await getPost(api, id, controller.signal);
    countsDuringLoad.current.delete(during);
    if (controller.signal.aborted) return;
    // A post deleted while it was loading stays deleted: the answer may predate it.
    if (result.ok) setState((current) => (current.status === 'deleted' ? current : { status: 'loaded', post: during.reduce(withLiveCounts, result.data) }));
    // A failed reload keeps the post on screen, unless it's gone, no longer readable or removed by a moderator.
    else if (result.error.kind !== 'aborted') {
      const { error } = result;
      setState((current) =>
        current.status === 'deleted' || (current.status === 'loaded' && !isUnreadable(error) && !isRemovedByModerator(error)) ? current : { status: 'error', error },
      );
    }
  }, [api, id]);

  useEffect(() => {
    void load();
    return () => loading.current?.abort();
  }, [load]);

  // Edited or pinned from its menu here or elsewhere. Deleted here, the screen leaves; deleted from
  // another screen above this one, it says so (going back from here would close the wrong screen).
  // After leaving its group, it's loaded again: it may now be for members only.
  const groupId = state.status === 'loaded' ? state.post.group.id : null;
  useEffect(
    () =>
      appEvents.subscribe((event) => {
        const action = postScreenActionFor(id, groupId, event);
        if (action === null) return;
        switch (action.kind) {
          case 'replace':
            setState({ status: 'loaded', post: action.post });
            return;
          case 'patch':
            setState((current) => (current.status === 'loaded' ? { status: 'loaded', post: patchPost(current.post, action.patch) } : current));
            return;
          case 'deleted':
            if (navigation.isFocused() && router.canGoBack()) router.back();
            else setState({ status: 'deleted' });
            return;
          case 'reload':
            load();
            return;
        }
      }),
    [id, groupId, load, navigation, router],
  );

  // Others' changes, from the realtime stream. Deleted by someone else, the post says so: the screen
  // doesn't leave under the reader.
  useLiveSignal((signal) => {
    const step = postScreenLiveStep(id, groupId, signal);
    if (step === null) return;
    switch (step.kind) {
      case 'counts':
        for (const during of countsDuringLoad.current) during.push(step.counts);
        setState((current) => {
          if (current.status !== 'loaded') return current;
          const post = withLiveCounts(current.post, step.counts);
          return post === current.post ? current : { status: 'loaded', post };
        });
        return;
      case 'replace':
        // An edit fetched just before the deletion doesn't bring it back.
        setState((current) => (current.status === 'deleted' ? current : { status: 'loaded', post: step.post }));
        return;
      case 'deleted':
        setState({ status: 'deleted' });
        if (navigation.isFocused()) announce('This post was deleted.');
        return;
      case 'reload':
        load();
        return;
    }
  });

  // The routing fetches the post when someone edits it (or, for its "Seen by" faces, someone sees
  // it and the reader may see who), while it's shown here.
  useEffect(() => postHolders.hold((postId) => (postId === id ? loaded.current : undefined)), [id]);

  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  if (state.status === 'loaded') {
    return <PostThread post={state.post} now={now} onPressMore={openMenu} onReloadPost={refresh} reloadingPost={refreshing} focusComment={comment === '1'} target={target} />;
  }

  return (
    <StackScroll refreshing={refreshing} onRefresh={refresh}>
      {state.status === 'loading' ? (
        <View style={{ alignItems: 'center', paddingVertical: spacing[600] }}>
          <ProgressCircle label="Loading the post" />
        </View>
      ) : state.status === 'deleted' ? (
        <View style={{ minHeight: 320 }}>
          <EmptyState icon="compose" title="This post was deleted" description="It’s no longer available." />
        </View>
      ) : isRemovedByModerator(state.error) ? (
        <View style={{ minHeight: 320 }}>
          <EmptyState icon="compose" title={REMOVED_POST_COPY.title} description={REMOVED_POST_COPY.description}>
            {/* Opened from a link (a notification) there may be nowhere to go back to: Home, then. */}
            <Button variant="secondary" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}>
              {router.canGoBack() ? 'Go back' : 'Go to Home'}
            </Button>
          </EmptyState>
        </View>
      ) : isProblem(state.error, 'not_found') ? (
        <View style={{ minHeight: 320 }}>
          <EmptyState icon="compose" title="This post isn’t available" description="It may have been deleted, or it’s in a group you can’t see." />
        </View>
      ) : isProblem(state.error, 'forbidden') ? (
        <View style={{ minHeight: 320 }}>
          <EmptyState icon="lock" title={LOCKED_POST_COPY.title} description={LOCKED_POST_COPY.description} />
        </View>
      ) : (
        <ErrorNotice error={state.error} onRetry={refresh} />
      )}
    </StackScroll>
  );
}
