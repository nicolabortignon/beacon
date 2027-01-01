import type { UserSummary } from '@beacon/core';
import { Button, InlineAlert, MAX_CONTENT_WIDTH, ProgressCircle, SearchField, Text, useTheme } from '@beacon/ui-native';
import { Stack, useRouter } from 'expo-router';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { AccessibilityInfo, FlatList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { HeaderButton } from '@/components/HeaderButton';
import { PersonRow } from '@/components/PersonRow';
import { listUsers } from '@/lib/accountsApi';
import {
  SEARCH_DEBOUNCE_MS,
  canLoadMore,
  directoryReducer,
  initialDirectoryState,
  normalizeQuery,
  searchAnnouncement,
  type DirectoryRequest,
} from '@/lib/directory';
import { apiErrorMessage } from '@/lib/messages';
import { useApi } from '@/lib/session';


/**
 * The People directory: search and an endless list (GET /users, 25 at a time). A plain FlatList:
 * FlashList isn't a dependency yet, and one page of short rows doesn't need it.
 */
export default function PeopleScreen() {
  const api = useApi();
  const { colors, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const [text, setText] = useState('');
  const [state, dispatch] = useReducer(directoryReducer, initialDirectoryState);
  const requestCount = useRef(0);
  const inFlight = useRef<AbortController | null>(null);

  /** One request at a time: a newer one cancels the older, and the reducer ignores stale answers. */
  const run = useCallback(
    async (request: DirectoryRequest, query: string, cursor: string | null) => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      const requestId = ++requestCount.current;
      dispatch({ type: 'start', request, query, requestId });
      const result = await listUsers(api, { q: query, cursor }, controller.signal);
      if (result.ok) dispatch({ type: 'page', requestId, page: result.data });
      else if (result.error.kind !== 'aborted') dispatch({ type: 'failed', requestId, error: result.error });
    },
    [api],
  );

  useEffect(() => () => inFlight.current?.abort(), []);

  // Search as the person types, after a short pause; clearing the field shows everyone at once.
  const query = normalizeQuery(text);
  useEffect(() => {
    const timer = setTimeout(() => run('search', query, null), query === '' ? 0 : SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, run]);

  const announcement = searchAnnouncement(state);
  useEffect(() => {
    if (announcement !== null) AccessibilityInfo.announceForAccessibilityWithOptions(announcement, { queue: true });
  }, [announcement]);

  const loadMore = () => {
    if (canLoadMore(state)) run('load-more', state.query, state.nextCursor);
  };
  const retry = () => {
    if (state.request === 'load-more') run('load-more', state.query, state.nextCursor);
    else run(state.request, state.query, null);
  };

  const searching = state.request === 'search' && state.status === 'loading';
  const firstLoadFailed = state.status === 'error' && state.items.length === 0;
  const errorMessage = state.error !== null ? apiErrorMessage(state.error) : null;

  const footer =
    state.status === 'loading' && state.request === 'load-more' ? (
      <View style={{ paddingVertical: spacing[400], alignItems: 'center' }}>
        <ProgressCircle label="Loading more people" />
      </View>
    ) : state.status === 'error' && !firstLoadFailed && errorMessage !== null ? (
      <InlineAlert
        variant="notice"
        title={errorMessage.title}
        style={{ marginHorizontal: spacing[200], marginTop: spacing[300] }}
        action={
          <Button variant="secondary" onPress={retry}>
            Try again
          </Button>
        }
      >
        {errorMessage.detail}
      </InlineAlert>
    ) : undefined;

  const empty = searching ? (
    <View style={{ paddingVertical: spacing[600], alignItems: 'center' }}>
      <ProgressCircle label="Searching people" />
    </View>
  ) : firstLoadFailed && errorMessage !== null ? (
    <InlineAlert
      variant="notice"
      title={errorMessage.title}
      style={{ marginHorizontal: spacing[200] }}
      action={
        <Button variant="secondary" onPress={retry}>
          Try again
        </Button>
      }
    >
      {errorMessage.detail}
    </InlineAlert>
  ) : state.status === 'done' ? (
    <View style={{ paddingVertical: spacing[600], paddingHorizontal: spacing[200], gap: spacing[100], alignItems: 'center' }}>
      <Text variant="headingXs" style={{ textAlign: 'center' }}>
        {state.query !== '' ? `No one matches ‘${state.query}’` : 'No one here yet'}
      </Text>
      <Text tone="subdued" style={{ textAlign: 'center' }}>
        {state.query !== '' ? 'Check the spelling, or search by job title or department.' : 'People appear here once they join.'}
      </Text>
    </View>
  ) : undefined;

  return (
    <View style={{ flex: 1, backgroundColor: colors.backgroundBase }}>
      <Stack.Screen
        options={{
          headerRight: () => (
            <HeaderButton label="Org chart" accessibilityHint="Shows everyone by reporting line" onPress={() => router.push('/people/org-chart')} />
          ),
        }}
      />
      <View style={{ paddingHorizontal: spacing[400], paddingTop: spacing[200], paddingBottom: spacing[200] }}>
        <View style={{ width: '100%', maxWidth: MAX_CONTENT_WIDTH, alignSelf: 'center' }}>
          <SearchField label="Search people" value={text} onChangeText={setText} autoCapitalize="none" autoComplete="off" />
        </View>
      </View>
      <FlatList<UserSummary>
        data={state.items}
        keyExtractor={(person) => person.id}
        renderItem={({ item }) => <PersonRow person={item} />}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        ListEmptyComponent={empty}
        ListFooterComponent={footer}
        refreshing={state.request === 'refresh' && state.status === 'loading'}
        onRefresh={() => run('refresh', state.query, null)}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: spacing[200],
          paddingBottom: insets.bottom + spacing[400],
          width: '100%',
          maxWidth: MAX_CONTENT_WIDTH + 2 * spacing[200],
          alignSelf: 'center',
        }}
      />
    </View>
  );
}
