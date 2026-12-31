import type { Post } from '@beacon/core';
import { ProgressCircle, useTheme } from '@beacon/ui-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { EmptyState } from '@/components/EmptyState';
import { ErrorNotice } from '@/components/ErrorNotice';
import { PostCard, usePostMenu } from '@/components/PostCard';
import { StackScroll } from '@/components/Screen';
import type { ApiError } from '@/lib/api';
import { appEvents } from '@/lib/events';
import { getPost } from '@/lib/groupsApi';
import { useApi } from '@/lib/session';
import { useNow } from '@/lib/useNow';

type PostState = { readonly status: 'loading' } | { readonly status: 'loaded'; readonly post: Post } | { readonly status: 'error'; readonly error: ApiError };

/** One post (`GET /posts/{id}`), for links to a post. */
export default function PostScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const router = useRouter();
  const { spacing } = useTheme();
  const now = useNow();
  const openMenu = usePostMenu();
  const [state, setState] = useState<PostState>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const result = await getPost(api, id, signal);
      if (result.ok) setState({ status: 'loaded', post: result.data });
      else if (result.error.kind !== 'aborted') setState({ status: 'error', error: result.error });
    },
    [api, id],
  );

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  // Edited or pinned from its menu here or elsewhere; deleted posts leave.
  useEffect(
    () =>
      appEvents.subscribe((event) => {
        if (event.type === 'post-updated' && event.post.id === id) setState({ status: 'loaded', post: event.post });
        if (event.type === 'post-removed' && event.postId === id && router.canGoBack()) router.back();
      }),
    [id, router],
  );

  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  return (
    <StackScroll refreshing={refreshing} onRefresh={refresh}>
      {state.status === 'loading' ? (
        <View style={{ alignItems: 'center', paddingVertical: spacing[600] }}>
          <ProgressCircle label="Loading the post" />
        </View>
      ) : state.status === 'error' ? (
        state.error.kind === 'http' && state.error.status === 404 ? (
          <View style={{ minHeight: 320 }}>
            <EmptyState icon="compose" title="This post isn’t available" description="It may have been deleted, or it’s in a group you can’t see." />
          </View>
        ) : (
          <ErrorNotice error={state.error} onRetry={refresh} />
        )
      ) : (
        <PostCard post={state.post} showGroup now={now} onPressMore={openMenu} />
      )}
    </StackScroll>
  );
}
