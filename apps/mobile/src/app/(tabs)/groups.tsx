import type { GroupSummary } from '@beacon/core';
import { ActionButton, Button, ProgressCircle, SearchField, SegmentedControl, Text, useTheme } from '@beacon/ui-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { AccessibilityInfo, FlatList, View } from 'react-native';
import { ErrorNotice } from '@/components/ErrorNotice';
import { GroupRow } from '@/components/GroupRow';
import { Icon } from '@/components/Icon';
import { Screen } from '@/components/Screen';
import type { ApiError } from '@/lib/api';
import { SEARCH_DEBOUNCE_MS, normalizeQuery } from '@/lib/directory';
import { appEvents } from '@/lib/events';
import { discoverEmptyMessage } from '@/lib/groups';
import { discoverGroups, listMyGroups } from '@/lib/groupsApi';
import { useLiveSignal } from '@/lib/live/context';
import { canLoadMoreItems, createListReducer, initialListState, matchesSearch, searchAnnouncement, type ListRequest } from '@/lib/pagedList';
import { useApi, useSession } from '@/lib/session';
import { useNow } from '@/lib/useNow';

type Tab = 'yours' | 'discover';

const TABS = [
  { value: 'yours', label: 'Yours', accessibilityHint: 'Shows the groups you belong to' },
  { value: 'discover', label: 'Discover', accessibilityHint: 'Shows groups you can join' },
] as const;

const discoverReducer = createListReducer<GroupSummary>((group) => group.id);

type MineState =
  | { readonly status: 'loading' }
  | { readonly status: 'loaded'; readonly groups: readonly GroupSummary[] }
  | { readonly status: 'error'; readonly error: ApiError };

/**
 * Groups: the person's own (Yours) and the groups they could join (Discover): open and closed ones,
 * and, for the organisation's owners and admins, secret ones too, marked Secret (Peacock).
 */
export default function GroupsScreen() {
  const api = useApi();
  const { user: me } = useSession();
  const router = useRouter();
  const { colors, spacing } = useTheme();
  const now = useNow();
  const [tab, setTab] = useState<Tab>('yours');
  const [text, setText] = useState('');
  const query = normalizeQuery(text);

  // Yours: up to 500 groups in one answer, filtered here as the person types.
  const [mine, setMine] = useState<MineState>({ status: 'loading' });
  const [refreshingMine, setRefreshingMine] = useState(false);
  // Only the latest load's answer is used: reloads (focus, live membership changes) can overlap.
  const mineLoads = useRef(0);
  const loadMine = useCallback(
    async (signal?: AbortSignal) => {
      const load = ++mineLoads.current;
      const result = await listMyGroups(api, signal);
      if (load !== mineLoads.current) return;
      if (result.ok) setMine({ status: 'loaded', groups: result.data.items });
      // A failed reload keeps the groups already shown.
      else if (result.error.kind !== 'aborted') setMine((current) => (current.status === 'loaded' ? current : { status: 'error', error: result.error }));
    },
    [api],
  );
  // Reloaded whenever the tab comes back into view: the person may have joined or left a group.
  useFocusEffect(
    useCallback(() => {
      const controller = new AbortController();
      loadMine(controller.signal);
      return () => controller.abort();
    }, [loadMine]),
  );

  // Discover: a page at a time, searched on the server.
  const [discover, dispatch] = useReducer(discoverReducer, undefined, () => initialListState<GroupSummary>());
  const requestCount = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const runDiscover = useCallback(
    async (request: ListRequest, search: string, cursor: string | null) => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      const requestId = ++requestCount.current;
      dispatch({ type: 'start', request, query: search, requestId });
      const result = await discoverGroups(api, { q: search, cursor }, controller.signal);
      if (result.ok) dispatch({ type: 'page', requestId, page: result.data });
      else if (result.error.kind !== 'aborted') dispatch({ type: 'failed', requestId, error: result.error });
    },
    [api],
  );
  useEffect(() => () => inFlight.current?.abort(), []);

  // Search Discover as the person types, after a pause; only once the tab has been opened.
  const discoverLoaded = discover.requestId !== 0;
  useEffect(() => {
    if (tab !== 'discover' || (discoverLoaded && discover.query === query)) return;
    const timer = setTimeout(() => runDiscover('search', query, null), query === '' ? 0 : SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [tab, query, discover.query, discoverLoaded, runDiscover]);

  // Joining, leaving or creating a group elsewhere changes both lists.
  const latestQuery = useRef(discover.query);
  useEffect(() => {
    latestQuery.current = discover.query;
  }, [discover.query]);
  useEffect(
    () =>
      appEvents.subscribe((event) => {
        if (event.type !== 'group-changed' && event.type !== 'group-left') return;
        loadMine();
        if (requestCount.current > 0) runDiscover('refresh', latestQuery.current, null);
      }),
    [loadMine, runDiscover],
  );

  // The reader was added, removed, approved or given another role elsewhere (the realtime stream), or
  // what was missed while away can't be replayed.
  useLiveSignal((signal) => {
    if (signal.type !== 'membership-changed' && signal.type !== 'resync') return;
    loadMine();
    if (requestCount.current > 0) runDiscover('refresh', latestQuery.current, null);
  });

  const announcement = tab === 'discover' ? searchAnnouncement(discover, { one: 'group', other: 'groups' }) : null;
  useEffect(() => {
    if (announcement !== null) AccessibilityInfo.announceForAccessibilityWithOptions(announcement, { queue: true });
  }, [announcement]);

  const yours = useMemo(() => (mine.status === 'loaded' ? mine.groups.filter((group) => matchesSearch(group.name, query)) : []), [mine, query]);

  const refreshMine = async () => {
    setRefreshingMine(true);
    await loadMine();
    setRefreshingMine(false);
  };

  const centred = (content: ReactNode) => <View style={{ paddingVertical: spacing[600], paddingHorizontal: spacing[200], gap: spacing[100], alignItems: 'center' }}>{content}</View>;
  const message = (title: string, detail: string) =>
    centred(
      <>
        <Text variant="headingXs" style={{ textAlign: 'center' }}>
          {title}
        </Text>
        <Text tone="subdued" style={{ textAlign: 'center' }}>
          {detail}
        </Text>
      </>,
    );

  let empty: ReactElement | undefined;
  if (tab === 'yours') {
    if (mine.status === 'loading') empty = centred(<ProgressCircle label="Loading your groups" />);
    else if (mine.status === 'error') empty = <ErrorNotice error={mine.error} onRetry={() => loadMine()} />;
    else if (query !== '') empty = message(`None of your groups match ‘${query}’`, 'Try Discover to find other groups.');
    else
      empty = (
        <View>
          {message('You’re not in any groups yet', 'Find groups to join in Discover, or create one.')}
          <Button variant="secondary" onPress={() => setTab('discover')}>
            Discover groups
          </Button>
        </View>
      );
  } else if (discover.status === 'loading' && discover.request === 'search') {
    empty = centred(<ProgressCircle label="Loading groups" />);
  } else if (discover.status === 'error' && discover.items.length === 0 && discover.error !== null) {
    empty = <ErrorNotice error={discover.error} onRetry={() => runDiscover('search', discover.query, null)} />;
  } else if (discover.status === 'done') {
    empty =
      discover.query !== ''
        ? message(`No groups match ‘${discover.query}’`, 'Check the spelling, or create the group yourself.')
        : message('No more groups to join', discoverEmptyMessage(me?.orgRole));
  }

  const footer =
    tab === 'discover' && discover.status === 'loading' && discover.request === 'load-more' ? (
      centred(<ProgressCircle label="Loading more groups" />)
    ) : tab === 'discover' && discover.status === 'error' && discover.items.length > 0 && discover.error !== null ? (
      <ErrorNotice error={discover.error} onRetry={() => runDiscover('load-more', discover.query, discover.nextCursor)} style={{ marginTop: spacing[300] }} />
    ) : undefined;

  return (
    <Screen
      title="Groups"
      headerAction={
        <ActionButton label="Create group" accessibilityHint="Opens a form for a new group" onPress={() => router.push('/groups/new')}>
          <Icon name="plus" color={colors.neutralContent} />
        </ActionButton>
      }
    >
      <View style={{ gap: spacing[200], paddingTop: spacing[300], paddingBottom: spacing[200] }}>
        <SegmentedControl label="Show groups" options={TABS} value={tab} onChange={setTab} />
        <SearchField
          label={tab === 'yours' ? 'Search your groups' : 'Search groups'}
          value={text}
          onChangeText={setText}
          autoCapitalize="none"
          autoComplete="off"
        />
      </View>
      <FlatList<GroupSummary>
        data={tab === 'yours' ? yours : discover.items}
        extraData={now}
        keyExtractor={(group) => group.id}
        renderItem={({ item }) => <GroupRow group={item} now={now} />}
        ListEmptyComponent={empty}
        ListFooterComponent={footer}
        onEndReached={() => {
          if (tab === 'discover' && canLoadMoreItems(discover)) runDiscover('load-more', discover.query, discover.nextCursor);
        }}
        onEndReachedThreshold={0.5}
        refreshing={tab === 'yours' ? refreshingMine : discover.request === 'refresh' && discover.status === 'loading'}
        onRefresh={tab === 'yours' ? refreshMine : () => runDiscover('refresh', discover.query, null)}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1, marginHorizontal: -spacing[200] }}
        contentContainerStyle={{ paddingHorizontal: spacing[100], paddingBottom: spacing[500] }}
      />
    </Screen>
  );
}
