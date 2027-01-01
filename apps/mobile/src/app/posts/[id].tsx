import type { Post } from '@beacon/core';
import { ProgressCircle, useTheme } from '@beacon/ui-native';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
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
import { getPost } from '@/lib/groupsApi';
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

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const result = await getPost(api, id, signal);
      if (result.ok) setState({ status: 'loaded', post: result.data });
      // A failed reload keeps the post on screen, unless it's gone or no longer readable.
      else if (result.error.kind !== 'aborted') {
        const { error } = result;
        setState((current) => (current.status === 'loaded' && !isUnreadable(error) ? current : { status: 'error', error }));
      }
    },
    [api, id],
  );

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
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
      ) : isProblem(state.error, 'not_found') ? (
        <View style={{ minHeight: 320 }}>
          <EmptyState icon="compose" title="This post isn’t available" description="It may have been deleted, or it’s in a group you can’t see." />
        </View>
      ) : isProblem(state.error, 'forbidden') ? (
        <View style={{ minHeight: 320 }}>
          <EmptyState icon="lock" title="Only members can read this post" description="It’s in a group whose posts are for members only." />
        </View>
      ) : (
        <ErrorNotice error={state.error} onRetry={refresh} />
      )}
    </StackScroll>
  );
}
