import { CHAT_LIMITS, type UserSummary } from '@beacon/core';
import { InlineAlert, ListItem, MAX_CONTENT_WIDTH, ProgressCircle, SearchField, Tag, Text, TextField, useTheme } from '@beacon/ui-native';
import { Stack, useNavigation, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { FlatList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ErrorNotice } from '@/components/ErrorNotice';
import { HeaderButton } from '@/components/HeaderButton';
import { PersonAvatar } from '@/components/PersonAvatar';
import { listUsers } from '@/lib/accountsApi';
import { conversationsStore } from '@/lib/chat/conversations';
import { MAX_OTHERS, chosenText, nameError, startChat, startLabel, toggleChosen } from '@/lib/chat/newChat';
import { SEARCH_DEBOUNCE_MS, canLoadMore, directoryReducer, initialDirectoryState, normalizeQuery, type DirectoryRequest } from '@/lib/directory';
import { apiErrorMessage, type ErrorMessage } from '@/lib/messages';
import { jobLine } from '@/lib/profile';
import { useApi, useSession } from '@/lib/session';

/**
 * "New chat": find people in the directory and choose them. One person opens your one-to-one with
 * them (new, or as it is); two or more make a group, with a name if you give one. Those chosen show
 * as tags above the list, each removable. The conversation then takes this screen's place, so Back
 * goes to the list.
 */
export default function NewChatScreen() {
  const api = useApi();
  const { user } = useSession();
  const router = useRouter();
  const navigation = useNavigation();
  const { colors, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const [text, setText] = useState('');
  const [state, dispatch] = useReducer(directoryReducer, initialDirectoryState);
  const [chosen, setChosen] = useState<ReadonlyMap<string, UserSummary>>(new Map());
  const [name, setName] = useState('');
  const [starting, setStarting] = useState(false);
  const [alert, setAlert] = useState<ErrorMessage | null>(null);
  const [nameProblem, setNameProblem] = useState<string | undefined>(undefined);
  const requestCount = useRef(0);
  const inFlight = useRef<AbortController | null>(null);

  const run = useCallback(
    async (request: DirectoryRequest, query: string, cursor: string | null) => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      const requestId = ++requestCount.current;
      dispatch({ type: 'start', request, query: { q: query }, requestId });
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

  // You're in every chat you start: you aren't offered.
  const myId = user?.id;
  const people = useMemo(() => state.items.filter((person) => person.id !== myId), [state.items, myId]);
  const full = chosen.size >= MAX_OTHERS;
  const isGroup = chosen.size > 1;

  const start = async () => {
    if (chosen.size === 0 || starting) return;
    setStarting(true);
    setAlert(null);
    setNameProblem(undefined);
    const result = await startChat(api, [...chosen.keys()], isGroup ? name : '');
    setStarting(false);
    if (!result.ok) {
      const problem = nameError(result.error);
      if (problem !== undefined) setNameProblem(problem);
      else if (result.error.kind !== 'aborted') setAlert(apiErrorMessage(result.error));
      return;
    }
    // A group is listed from the moment it's made; a one-to-one from its first message.
    conversationsStore.dispatch({ type: 'fetched', conversation: result.data });
    // The person may have gone back already while the request ran.
    if (navigation.isFocused()) router.replace({ pathname: '/chat/[id]', params: { id: result.data.id } });
  };

  // The header changes only with the count and progress, not on every keystroke; it calls the latest start.
  const startLatest = useRef(start);
  useEffect(() => {
    startLatest.current = start;
  });
  const screenOptions = useMemo(
    () => ({
      headerRight: () => (
        <HeaderButton
          label={startLabel(chosen.size)}
          primary
          disabled={chosen.size === 0}
          busy={starting}
          onPress={() => void startLatest.current()}
          accessibilityHint={chosen.size > 1 ? 'Makes a group chat with the people you chose' : 'Opens your chat with the person you chose'}
        />
      ),
    }),
    [chosen.size, starting],
  );

  const searching = state.request === 'search' && state.status === 'loading';
  const empty = searching ? (
    <View style={{ paddingVertical: spacing[600], alignItems: 'center' }}>
      <ProgressCircle label="Searching people" />
    </View>
  ) : state.status === 'error' && state.items.length === 0 && state.error !== null ? (
    <ErrorNotice error={state.error} onRetry={() => run('search', state.query.q, null)} />
  ) : state.status === 'done' ? (
    <Text tone="subdued" style={{ textAlign: 'center', paddingVertical: spacing[600] }}>
      {state.query.q !== '' ? `No one matches ‘${state.query.q}’.` : 'No one to chat with yet.'}
    </Text>
  ) : undefined;

  return (
    <View style={{ flex: 1, backgroundColor: colors.backgroundBase }}>
      <Stack.Screen options={screenOptions} />
      <View style={{ paddingHorizontal: spacing[400], paddingTop: spacing[200], paddingBottom: spacing[200] }}>
        <View style={{ width: '100%', maxWidth: MAX_CONTENT_WIDTH, alignSelf: 'center', gap: spacing[200] }}>
          <SearchField label="Find people" value={text} onChangeText={setText} autoCapitalize="none" autoComplete="off" />
          <Text variant="meta" accessibilityLiveRegion="polite">
            {chosenText(chosen.size)}
          </Text>
          {chosen.size > 0 ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[100] }}>
              {[...chosen.values()].map((person) => (
                <Tag key={person.id} onRemove={() => setChosen((current) => toggleChosen(current, person))}>
                  {person.displayName}
                </Tag>
              ))}
            </View>
          ) : null}
          {isGroup ? (
            <TextField
              label="Group name"
              value={name}
              onChangeText={(next) => {
                setName(next);
                setNameProblem(undefined);
              }}
              maxLength={CHAT_LIMITS.nameMaxLength}
              description="Optional. Without a name, the group is named after its people."
              errorMessage={nameProblem}
              autoCapitalize="sentences"
            />
          ) : null}
          {alert !== null ? (
            <InlineAlert variant="negative" title={alert.title}>
              {alert.detail}
            </InlineAlert>
          ) : null}
        </View>
      </View>
      <FlatList<UserSummary>
        data={people}
        extraData={chosen}
        keyExtractor={(person) => person.id}
        renderItem={({ item }) => {
          const isChosen = chosen.has(item.id);
          return (
            <ListItem
              title={item.displayName}
              strong
              description={jobLine(item)}
              leading={<PersonAvatar person={item} size={44} />}
              selected={isChosen}
              disabled={full && !isChosen}
              onPress={() => setChosen((current) => toggleChosen(current, item))}
            />
          );
        }}
        onEndReached={() => {
          if (canLoadMore(state)) run('load-more', state.query.q, state.nextCursor);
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
