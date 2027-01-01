import { SEARCH_TYPES, isSearchableQuery, normaliseSearchQuery, type SearchType, type TypeaheadResults } from '@beacon/core';
import { Button, InlineAlert, ListItem, MAX_CONTENT_WIDTH, ProgressCircle, SearchField, Text, useTheme } from '@beacon/ui-native';
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { AccessibilityInfo, FlatList, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EmptyState } from '@/components/EmptyState';
import { Icon } from '@/components/Icon';
import { SearchResultRow } from '@/components/search/SearchResultRow';
import { TypeFilter } from '@/components/search/TypeFilter';
import {
  TYPEAHEAD_DEBOUNCE_MS,
  canLoadMore,
  initialSearchState,
  noResultsMessage,
  searchAnnouncement,
  searchErrorMessage,
  searchReducer,
  searchRows,
  searchSubmission,
  searchView,
  type SearchRequestKind,
  type SearchRow,
} from '@/lib/search';
import { search, searchTypeParam, suggestsNothing, typeahead } from '@/lib/searchApi';
import { useApi } from '@/lib/session';
import { useNow } from '@/lib/useNow';

/** Suggestions for what was typed, once they've arrived. */
interface Suggestions {
  readonly query: string;
  readonly results: TypeaheadResults;
}

/**
 * Search (reached from Home): people, groups, posts and comments the person may see. Typing
 * suggests people and groups; submitting searches everything, filtered by type, a page at a time.
 * Opens with `q` and `type` from its route parameters when they're given.
 */
export default function SearchScreen() {
  const params = useLocalSearchParams<{ q?: string; type?: string }>();
  const api = useApi();
  const theme = useTheme();
  const { colors, spacing } = theme;
  const insets = useSafeAreaInsets();
  const now = useNow();
  const [text, setText] = useState(typeof params.q === 'string' ? params.q : '');
  const [type, setType] = useState<SearchType>(() => searchTypeParam(params.type));
  const [state, dispatch] = useReducer(searchReducer, initialSearchState);
  const [suggestions, setSuggestions] = useState<Suggestions | null>(null);
  /** Why the text in the field can't be searched, said at the field until it changes. */
  const [queryError, setQueryError] = useState<string | null>(null);
  const requestCount = useRef(0);
  const inFlight = useRef<AbortController | null>(null);

  /** One search request at a time: a newer one cancels the older, and the reducer ignores stale answers. */
  const run = useCallback(
    async (request: SearchRequestKind, query: string, searchType: SearchType, cursor: string | null) => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      const requestId = ++requestCount.current;
      dispatch({ type: 'start', request, requestId, query, searchType });
      const result = await search(api, { q: query, type: searchType, cursor }, controller.signal);
      if (result.ok) dispatch({ type: 'page', requestId, page: result.data });
      else if (result.error.kind !== 'aborted') dispatch({ type: 'failed', requestId, error: result.error });
    },
    [api],
  );

  useEffect(() => () => inFlight.current?.abort(), []);

  // A search given in the route runs at once.
  const initial = useRef(text);
  useEffect(() => {
    const submission = searchSubmission(initial.current);
    if (submission.kind === 'search') run('search', submission.query, type, null);
    else if (submission.kind === 'invalid') setQueryError(submission.message);
    // Only when the screen opens: later searches are submitted.
  }, []);

  const submit = (value: string = text) => {
    const submission = searchSubmission(value);
    if (submission.kind === 'invalid') {
      // Said now, and kept as the field's hint; queued, so VoiceOver doesn't cut it off after
      // the Search key.
      setQueryError(submission.message);
      AccessibilityInfo.announceForAccessibilityWithOptions(submission.message, { queue: true });
      return;
    }
    if (submission.kind === 'empty') return;
    setQueryError(null);
    setSuggestions(null);
    run('search', submission.query, type, null);
  };

  const chooseType = (next: SearchType) => {
    setType(next);
    if (state.query !== '') run('search', state.query, next, null);
  };

  // Suggestions while the text differs from the search shown, after a pause in typing.
  const typed = normaliseSearchQuery(text);
  const suggesting = typed !== '' && typed !== state.query;
  useEffect(() => {
    if (!suggesting || suggestsNothing(typed)) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const result = await typeahead(api, typed, controller.signal);
      // Suggestions are a convenience: when they fail, submitting still searches.
      if (result.ok) setSuggestions({ query: typed, results: result.data });
    }, TYPEAHEAD_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, suggesting, typed]);

  const changeText = (value: string) => {
    setText(value);
    setQueryError(null);
    if (normaliseSearchQuery(value) === '') {
      // Cleared: back to the start.
      inFlight.current?.abort();
      setSuggestions(null);
      dispatch({ type: 'clear' });
    }
  };

  const announcement = searchAnnouncement(state);
  useEffect(() => {
    if (announcement !== null) AccessibilityInfo.announceForAccessibilityWithOptions(announcement, { queue: true });
  }, [announcement]);

  const loadMore = () => {
    if (canLoadMore(state)) run('load-more', state.query, state.type, state.nextCursor);
  };
  const retry = () => {
    if (state.request === 'load-more') run('load-more', state.query, state.type, state.nextCursor);
    else run('search', state.query, state.type, null);
  };

  const rows = searchRows(state);
  const view = searchView(state, text);
  const errorMessage = state.error !== null ? searchErrorMessage(state.error) : null;
  const contentWidth = { width: '100%', maxWidth: MAX_CONTENT_WIDTH, alignSelf: 'center' } as const;

  const errorAlert =
    errorMessage !== null ? (
      <InlineAlert
        variant="notice"
        title={errorMessage.title}
        style={{ marginHorizontal: spacing[100], marginTop: spacing[300] }}
        action={
          <Button variant="secondary" onPress={retry}>
            Try again
          </Button>
        }
      >
        {errorMessage.detail}
      </InlineAlert>
    ) : null;

  const renderRow = ({ item }: { item: SearchRow }) => {
    switch (item.kind) {
      case 'header':
        return (
          <Text variant="titleSm" accessibilityRole="header" style={{ marginTop: spacing[400], marginBottom: spacing[100], marginHorizontal: spacing[300] }}>
            {item.title}
          </Text>
        );
      case 'see-all':
        return (
          <View style={{ alignItems: 'flex-start', paddingHorizontal: spacing[300], paddingVertical: spacing[100] }}>
            <Button variant="secondary" onPress={() => chooseType(item.type)}>
              {item.label}
            </Button>
          </View>
        );
      case 'result':
        return <SearchResultRow result={item.result} now={now} />;
    }
  };

  let body;
  if (view === 'suggestions') {
    const shown = suggestions !== null && suggestions.query === typed ? suggestions.results : null;
    body = (
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={[contentWidth, { paddingHorizontal: spacing[200], paddingBottom: insets.bottom + spacing[400] }]}
      >
        <ListItem
          title={`Search for ‘${typed}’`}
          leading={<Icon name="search" color={colors.neutralSubduedContent} />}
          accessibilityHint="Searches people, groups, posts and comments"
          onPress={() => submit(typed)}
        />
        {typed.startsWith('#') ? (
          <Text tone="subdued" style={{ marginHorizontal: spacing[300], marginTop: spacing[200] }}>
            Hashtags find posts that use them.
          </Text>
        ) : null}
        {shown !== null && shown.people.length > 0 ? (
          <Text variant="titleSm" accessibilityRole="header" style={{ marginTop: spacing[300], marginHorizontal: spacing[300] }}>
            People
          </Text>
        ) : null}
        {shown?.people.map((result) => <SearchResultRow key={`person:${result.person.id}`} result={result} now={now} />)}
        {shown !== null && shown.groups.length > 0 ? (
          <Text variant="titleSm" accessibilityRole="header" style={{ marginTop: spacing[300], marginHorizontal: spacing[300] }}>
            Groups
          </Text>
        ) : null}
        {shown?.groups.map((result) => <SearchResultRow key={`group:${result.group.id}`} result={result} now={now} />)}
      </ScrollView>
    );
  } else if (view === 'idle') {
    body = (
      <EmptyState
        icon="search"
        title="Search Beacon"
        description="Find people, groups, posts and comments. Put exact words in “quotes”, leave a word out with -word, and find posts with #hashtags."
      />
    );
  } else if (view === 'searching') {
    body = (
      <View style={{ paddingVertical: spacing[600], alignItems: 'center' }}>
        <ProgressCircle label="Searching" />
      </View>
    );
  } else if (view === 'failed') {
    body = <View style={contentWidth}>{errorAlert}</View>;
  } else if (view === 'no-results') {
    const message = noResultsMessage(state);
    body = <EmptyState icon="search" title={message.title} description={message.detail} />;
  } else {
    const header =
      state.hashtags.length > 0 ? (
        <Text tone="subdued" style={{ marginHorizontal: spacing[300], marginBottom: spacing[200] }}>
          {`Posts with ${state.hashtags.map((tag) => `#${tag}`).join(' and ')}, newest first`}
        </Text>
      ) : null;
    const footer =
      state.status === 'loading' ? (
        <View style={{ paddingVertical: spacing[400], alignItems: 'center' }}>
          <ProgressCircle label="Loading more results" />
        </View>
      ) : state.status === 'error' ? (
        errorAlert
      ) : canLoadMore(state) ? (
        // Besides loading near the end: a way to ask that works with every assistive technology.
        <View style={{ alignItems: 'center', paddingVertical: spacing[300] }}>
          <Button variant="secondary" onPress={loadMore}>
            Show more
          </Button>
        </View>
      ) : null;
    body = (
      <FlatList<SearchRow>
        data={rows}
        keyExtractor={(row) => row.key}
        renderItem={renderRow}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        ListHeaderComponent={header ?? undefined}
        ListFooterComponent={footer ?? undefined}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1 }}
        contentContainerStyle={[contentWidth, { paddingHorizontal: spacing[200], paddingBottom: insets.bottom + spacing[400] }]}
      />
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.backgroundBase }}>
      <View style={{ paddingHorizontal: spacing[400], paddingTop: spacing[200], paddingBottom: spacing[200], gap: spacing[200] }}>
        <View style={contentWidth}>
          <SearchField
            label="Search people, groups and posts"
            value={text}
            onChangeText={changeText}
            onSubmitEditing={() => submit()}
            autoFocus={!isSearchableQuery(initial.current)}
            autoCapitalize="none"
            autoComplete="off"
            // The field carries what's wrong for screen readers, as text fields do.
            accessibilityHint={queryError ?? undefined}
          />
          {queryError !== null ? (
            // Read as the field's hint, so screen readers don't come across it twice.
            <Text variant="meta" tone="negative" aria-hidden style={{ marginTop: spacing[85], marginHorizontal: spacing[300] }}>
              {queryError}
            </Text>
          ) : null}
        </View>
        <View style={contentWidth}>
          <TypeFilter types={SEARCH_TYPES} value={type} onChange={chooseType} />
        </View>
      </View>
      {body}
    </View>
  );
}
