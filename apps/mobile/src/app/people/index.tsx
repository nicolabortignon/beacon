import { hasDirectoryFilters, type DirectoryFilters, type UserSummary } from '@beacon/core';
import { Button, InlineAlert, MAX_CONTENT_WIDTH, Picker, ProgressCircle, SearchField, Text, useTheme } from '@beacon/ui-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useReducer, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, FlatList, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { HeaderButton } from '@/components/HeaderButton';
import { PersonRow } from '@/components/PersonRow';
import { getDirectoryFacets, listUsers } from '@/lib/accountsApi';
import {
  ALL_FILTER_KEY,
  canLoadMore,
  directoryEmptyMessage,
  directoryFiltersFromParams,
  directoryQuery,
  directoryReducer,
  filterPicker,
  initialDirectoryState,
  searchAnnouncement,
  searchDelay,
  withDirectoryFilter,
  type DirectoryFilterKind,
  type DirectoryQuery,
  type DirectoryRequest,
} from '@/lib/directory';
import { apiErrorMessage } from '@/lib/messages';
import { useApi } from '@/lib/session';
import { useDeferredFocus } from '@/lib/useDeferredFocus';
import { useDirectoryFacets, type DirectoryFacetsLoader } from '@/lib/useDirectoryFacets';

/**
 * The People directory: search, the department and location filters (Canopus), and an endless list
 * (GET /users, 25 at a time). Opens filtered by `department` and `location` from its route
 * parameters, as a profile links them. A plain FlatList: FlashList isn't a dependency yet, and one
 * page of short rows doesn't need it.
 */
export default function PeopleScreen() {
  const params = useLocalSearchParams<{ department?: string; location?: string }>();
  const api = useApi();
  const { colors, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const [text, setText] = useState('');
  const [filters, setFilters] = useState<DirectoryFilters>(() => directoryFiltersFromParams(params));
  const [state, dispatch] = useReducer(directoryReducer, initialDirectoryState);
  const requestCount = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  /** The query of the latest search started, so only typing waits before the next. */
  const lastSearch = useRef<DirectoryQuery>(initialDirectoryState.query);
  const searchField = useRef<ComponentRef<typeof TextInput>>(null);
  const focusSearchField = useDeferredFocus(searchField);

  /** One request at a time: a newer one cancels the older, and the reducer ignores stale answers. */
  const run = useCallback(
    async (request: DirectoryRequest, query: DirectoryQuery, cursor: string | null) => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      const requestId = ++requestCount.current;
      if (request === 'search') lastSearch.current = query;
      dispatch({ type: 'start', request, query, requestId });
      const result = await listUsers(api, { ...query, cursor }, controller.signal);
      if (result.ok) dispatch({ type: 'page', requestId, page: result.data });
      else if (result.error.kind !== 'aborted') dispatch({ type: 'failed', requestId, error: result.error });
    },
    [api],
  );

  useEffect(() => () => inFlight.current?.abort(), []);

  // Search as the person types, after a short pause; a cleared field or a new filter shows its list
  // at once, from the first page.
  const { q, department, location } = directoryQuery(text, filters);
  useEffect(() => {
    const query = directoryQuery(q, { department, location });
    const timer = setTimeout(() => run('search', query, null), searchDelay(lastSearch.current, query));
    return () => clearTimeout(timer);
  }, [q, department, location, run]);

  const announcement = searchAnnouncement(state);
  useEffect(() => {
    if (announcement !== null) AccessibilityInfo.announceForAccessibilityWithOptions(announcement, { queue: true });
  }, [announcement]);

  // The filters' choices load on their own: the list never waits for them. Until those of the
  // filters in use arrive, or if they can't be loaded, each picker offers "All" and the value chosen,
  // unless its list doesn't depend on the filter changed (see useDirectoryFacets); while they load,
  // it says so under the field.
  const loadFacets = useCallback<DirectoryFacetsLoader>((chosen, signal) => getDirectoryFacets(api, chosen, signal), [api]);
  const { departments, locations, loading: facetsLoading, failure: facetsFailure, reload: reloadFacets } = useDirectoryFacets(loadFacets, filters);
  const filtered = hasDirectoryFilters(filters);
  const pickers = (['department', 'location'] as const).map((kind: DirectoryFilterKind) => ({
    kind,
    ...filterPicker(kind, kind === 'department' ? departments : locations, filters[kind], facetsLoading),
  }));
  const choose = (kind: DirectoryFilterKind, key: string) =>
    setFilters((current) => withDirectoryFilter(current, kind, key === ALL_FILTER_KEY ? null : key));

  // Clear filters goes with the filters, so screen reader focus moves back to the search field: once
  // the button has gone, so iOS doesn't move VoiceOver elsewhere after it (see useDeferredFocus).
  const clearFilters = () => {
    setFilters({});
    focusSearchField();
  };

  const loadMore = () => {
    if (canLoadMore(state)) run('load-more', state.query, state.nextCursor);
  };
  const refresh = () => {
    reloadFacets();
    run('refresh', state.query, null);
  };
  const retry = () => {
    if (state.request === 'load-more') run('load-more', state.query, state.nextCursor);
    else run(state.request, state.query, null);
  };

  const searching = state.request === 'search' && state.status === 'loading';
  const firstLoadFailed = state.status === 'error' && state.items.length === 0;
  const errorMessage = state.error !== null ? apiErrorMessage(state.error) : null;
  const emptyMessage = directoryEmptyMessage(state.query);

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
        {emptyMessage.title}
      </Text>
      <Text tone="subdued" style={{ textAlign: 'center' }}>
        {emptyMessage.detail}
      </Text>
    </View>
  ) : undefined;

  // Under the search field, scrolling with the list so they never crowd it out at large text sizes.
  const filterControls = (
    <View style={{ paddingHorizontal: spacing[200], paddingBottom: spacing[300], gap: spacing[300] }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[200] }}>
        {pickers.map((picker) => (
          <Picker
            key={picker.kind}
            label={picker.label}
            items={picker.items}
            selectedKey={picker.selectedKey}
            description={picker.description}
            onSelectionChange={(key) => choose(picker.kind, key)}
            bottomInset={insets.bottom}
            style={{ flexGrow: 1, flexBasis: 150 }}
          />
        ))}
      </View>
      {facetsFailure !== null ? (
        <InlineAlert
          variant="notice"
          title="Filters couldn’t be loaded"
          announceKey={facetsFailure.attempt}
          action={
            <Button variant="secondary" isPending={facetsLoading} onPress={reloadFacets}>
              Try again
            </Button>
          }
        >
          {apiErrorMessage(facetsFailure.error).detail}
        </InlineAlert>
      ) : null}
      {filtered ? (
        <Button
          variant="secondary"
          fillStyle="outline"
          accessibilityHint="Lists people in every department and location"
          onPress={clearFilters}
          style={{ alignSelf: 'flex-start' }}
        >
          Clear filters
        </Button>
      ) : null}
    </View>
  );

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
          <SearchField ref={searchField} label="Search people" value={text} onChangeText={setText} autoCapitalize="none" autoComplete="off" />
        </View>
      </View>
      <FlatList<UserSummary>
        data={state.items}
        keyExtractor={(person) => person.id}
        renderItem={({ item }) => <PersonRow person={item} />}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        ListHeaderComponent={filterControls}
        ListEmptyComponent={empty}
        ListFooterComponent={footer}
        refreshing={state.request === 'refresh' && state.status === 'loading'}
        onRefresh={refresh}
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
