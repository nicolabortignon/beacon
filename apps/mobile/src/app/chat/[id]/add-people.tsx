import { CHAT_LIMITS, type UserSummary } from '@beacon/core';
import { Button, InlineAlert, ListItem, MAX_CONTENT_WIDTH, ProgressCircle, RadioGroup, SearchField, Tag, Text, useShowToast, useTheme } from '@beacon/ui-native';
import { Stack, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { FlatList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EmptyState } from '@/components/EmptyState';
import { ErrorNotice } from '@/components/ErrorNotice';
import { HeaderButton } from '@/components/HeaderButton';
import { PersonAvatar } from '@/components/PersonAvatar';
import { listUsers } from '@/lib/accountsApi';
import { isProblem } from '@/lib/api';
import { HISTORY_HELP, HISTORY_LABEL, HISTORY_OPTIONS, addLabel, chosenText } from '@/lib/chat/addPeople';
import { useAddPeople } from '@/lib/chat/useAddPeople';
import { SEARCH_DEBOUNCE_MS, canLoadMore, directoryReducer, initialDirectoryState, normalizeQuery, type DirectoryRequest } from '@/lib/directory';
import { jobLine } from '@/lib/profile';
import { useApi, useSession } from '@/lib/session';

/**
 * "Add people" to a group chat, for its admins (Bellatrix): find people in the directory and choose
 * them (people already in it aren't offered, and no more than the chat has room for), then answer
 * "Chat history" (only new messages, chosen to start with, or the chat's history shared), asked only
 * when there's a history to share. The header's Add sends it; the toast says who was added and goes
 * back to the conversation. A refusal shows at the top and keeps everything chosen; a reader who is
 * no longer an admin, or a chat with no room left, is told so instead of a picker. Nothing custom:
 * the kit's SearchField, Tags, ListItems, RadioGroup and InlineAlert, as New chat and a group's Add
 * people have them.
 */
export default function AddPeopleScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const { user } = useSession();
  const router = useRouter();
  const navigation = useNavigation();
  const showToast = useShowToast();
  const { colors, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const adding = useAddPeople(api, id, user?.id ?? '');
  const { chosen, saving, isInIt, room } = adding;
  const [text, setText] = useState('');
  const [state, dispatch] = useReducer(directoryReducer, initialDirectoryState);
  const requestCount = useRef(0);
  const inFlight = useRef<AbortController | null>(null);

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

  const query = normalizeQuery(text);
  useEffect(() => {
    const timer = setTimeout(() => run('search', query, null), query === '' ? 0 : SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, run]);

  const people = useMemo(() => state.items.filter((person) => !isInIt(person.id)), [state.items, isInIt]);
  const full = chosen.size >= room;
  // What the rows show besides the person: whether they're chosen, and whether they can be.
  const rowsDependOn = useMemo(() => ({ chosen, saving, full }), [chosen, saving, full]);
  const ready = adding.canAdd && !adding.isFull;

  const add = async () => {
    const added = await adding.add();
    if (added === null) return;
    showToast('positive', added);
    // The person may have gone back already while the request ran.
    if (navigation.isFocused()) router.back();
  };

  // The header changes only with the count and progress, not on every keystroke; it calls the latest add.
  const addLatest = useRef(add);
  useEffect(() => {
    addLatest.current = add;
  });
  const screenOptions = useMemo(
    () => ({
      headerRight: ready
        ? () => (
            <HeaderButton
              label="Add"
              accessibilityLabel={addLabel(chosen.size)}
              primary
              disabled={chosen.size === 0}
              busy={saving}
              onPress={() => void addLatest.current()}
              accessibilityHint="Adds the people you chose to the chat"
            />
          )
        : undefined,
    }),
    [ready, chosen.size, saving],
  );
  const header = <Stack.Screen options={screenOptions} />;

  if (adding.status === 'loading') {
    return (
      <View style={{ flex: 1, backgroundColor: colors.backgroundBase, alignItems: 'center', paddingTop: spacing[600] }}>
        {header}
        <ProgressCircle label="Loading" />
      </View>
    );
  }

  if (adding.status === 'error') {
    const { error } = adding;
    return (
      <View style={{ flex: 1, backgroundColor: colors.backgroundBase, padding: spacing[400] }}>
        {header}
        {error === null || isProblem(error, 'not_found') ? (
          <EmptyState icon="chat" title="This conversation isn’t available" description="You may have left it or been removed, or the link is wrong.">
            <Button variant="secondary" fillStyle="outline" onPress={() => router.dismissTo('/chat')}>
              Go to Chat
            </Button>
          </EmptyState>
        ) : (
          <ErrorNotice error={error} onRetry={adding.reload} />
        )}
      </View>
    );
  }

  if (!adding.canAdd) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.backgroundBase, padding: spacing[400] }}>
        {header}
        <EmptyState icon="people" title="You can’t add people to this chat" description="Only this group chat’s admins can add people to it." />
      </View>
    );
  }

  if (adding.isFull) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.backgroundBase, padding: spacing[400] }}>
        {header}
        <EmptyState
          icon="people"
          title={`${adding.title} is full`}
          description={`A group chat can have up to ${CHAT_LIMITS.maxMembers} people. Someone needs to leave or be removed before anyone else can be added.`}
        />
      </View>
    );
  }

  const searching = state.request === 'search' && state.status === 'loading';
  const empty = searching ? (
    <View style={{ paddingVertical: spacing[600], alignItems: 'center' }}>
      <ProgressCircle label="Searching people" />
    </View>
  ) : state.status === 'error' && state.items.length === 0 && state.error !== null ? (
    <ErrorNotice error={state.error} onRetry={() => run('search', state.query, null)} />
  ) : state.status === 'done' ? (
    <Text tone="subdued" style={{ textAlign: 'center', paddingVertical: spacing[600] }}>
      {state.query !== '' ? `No one matches ‘${state.query}’.` : 'No one to add yet.'}
    </Text>
  ) : undefined;

  const column = { width: '100%', maxWidth: MAX_CONTENT_WIDTH, alignSelf: 'center', gap: spacing[200] } as const;
  // Under the chosen people and above the matches, so the choice is in view before Add.
  const chosenAndChoice = (
    <View style={[column, { paddingHorizontal: spacing[200], paddingBottom: spacing[200] }]}>
      <Text variant="meta" accessibilityLiveRegion="polite">
        {chosenText(chosen.size, room)}
      </Text>
      {chosen.size > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[100] }}>
          {[...chosen.values()].map((person) => (
            <Tag key={person.id} disabled={saving} onRemove={() => adding.toggle(person)}>
              {person.displayName}
            </Tag>
          ))}
        </View>
      ) : null}
      {adding.canShare ? (
        <RadioGroup
          label={HISTORY_LABEL}
          options={HISTORY_OPTIONS}
          value={adding.history}
          onChange={adding.setHistory}
          description={HISTORY_HELP}
          disabled={saving}
          style={{ paddingTop: spacing[200] }}
        />
      ) : null}
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.backgroundBase }}>
      {header}
      <View style={{ paddingHorizontal: spacing[400], paddingTop: spacing[200], paddingBottom: spacing[200] }}>
        <View style={column}>
          {adding.alert !== null ? (
            <InlineAlert variant="negative" title={adding.alert.title} announceKey={adding.alertKey}>
              {adding.alert.detail}
            </InlineAlert>
          ) : null}
          <SearchField label="Find people" value={text} onChangeText={setText} disabled={saving} autoCapitalize="none" autoComplete="off" />
        </View>
      </View>
      <FlatList<UserSummary>
        data={people}
        extraData={rowsDependOn}
        keyExtractor={(person) => person.id}
        ListHeaderComponent={chosenAndChoice}
        renderItem={({ item }) => {
          const isChosen = chosen.has(item.id);
          return (
            <ListItem
              title={item.displayName}
              strong
              description={jobLine(item)}
              leading={<PersonAvatar person={item} size={44} />}
              selected={isChosen}
              disabled={saving || (full && !isChosen)}
              onPress={() => adding.toggle(item)}
            />
          );
        }}
        onEndReached={() => {
          if (canLoadMore(state)) run('load-more', state.query, state.nextCursor);
        }}
        onEndReachedThreshold={0.5}
        ListEmptyComponent={empty}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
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
