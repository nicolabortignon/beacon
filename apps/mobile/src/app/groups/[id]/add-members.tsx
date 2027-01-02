import { GROUP_LIMITS, type UserSummary } from '@beacon/core';
import { InlineAlert, MAX_CONTENT_WIDTH, ProgressCircle, SearchField, Text, useTheme } from '@beacon/ui-native';
import { Stack, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { AccessibilityInfo, FlatList, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ErrorNotice } from '@/components/ErrorNotice';
import { HeaderButton } from '@/components/HeaderButton';
import { Icon } from '@/components/Icon';
import { PersonAvatar } from '@/components/PersonAvatar';
import { listUsers } from '@/lib/accountsApi';
import { SEARCH_DEBOUNCE_MS, canLoadMore, directoryReducer, initialDirectoryState, normalizeQuery, type DirectoryRequest } from '@/lib/directory';
import { addMembers } from '@/lib/groupsApi';
import { apiErrorMessage, type ErrorMessage } from '@/lib/messages';
import { jobLine } from '@/lib/profile';
import { useApi } from '@/lib/session';


/** Choose people from the directory and add them to a group (up to 50 at a time). */
export default function AddMembersScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const router = useRouter();
  const navigation = useNavigation();
  const { colors, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const [text, setText] = useState('');
  const [state, dispatch] = useReducer(directoryReducer, initialDirectoryState);
  const [chosen, setChosen] = useState<ReadonlyMap<string, UserSummary>>(new Map());
  const [saving, setSaving] = useState(false);
  const [alert, setAlert] = useState<ErrorMessage | null>(null);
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

  const full = chosen.size >= GROUP_LIMITS.maxMembersPerAdd;
  const toggle = (person: UserSummary) =>
    setChosen((current) => {
      const next = new Map(current);
      if (next.has(person.id)) next.delete(person.id);
      else if (next.size < GROUP_LIMITS.maxMembersPerAdd) next.set(person.id, person);
      return next;
    });

  const add = async () => {
    if (chosen.size === 0 || saving) return;
    setSaving(true);
    setAlert(null);
    const result = await addMembers(api, id, [...chosen.keys()]);
    setSaving(false);
    if (!result.ok) {
      if (result.error.kind !== 'aborted') setAlert(apiErrorMessage(result.error));
      return;
    }
    const { added } = result.data;
    AccessibilityInfo.announceForAccessibilityWithOptions(
      added === 0 ? 'Everyone you chose was already a member.' : added === 1 ? 'Added 1 person.' : `Added ${added} people.`,
      { queue: true },
    );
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
      headerRight: () => (
        <HeaderButton
          label={chosen.size > 0 ? `Add ${chosen.size}` : 'Add'}
          primary
          disabled={chosen.size === 0}
          busy={saving}
          onPress={() => addLatest.current()}
          accessibilityHint="Adds the people you chose to the group"
        />
      ),
    }),
    [chosen.size, saving],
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
      {state.query.q !== '' ? `No one matches ‘${state.query.q}’.` : 'No one to add yet.'}
    </Text>
  ) : undefined;

  return (
    <View style={{ flex: 1, backgroundColor: colors.backgroundBase }}>
      <Stack.Screen options={screenOptions} />
      <View style={{ paddingHorizontal: spacing[400], paddingTop: spacing[200], paddingBottom: spacing[200] }}>
        <View style={{ width: '100%', maxWidth: MAX_CONTENT_WIDTH, alignSelf: 'center', gap: spacing[200] }}>
          <SearchField label="Search people" value={text} onChangeText={setText} autoCapitalize="none" autoComplete="off" />
          <Text variant="meta" accessibilityLiveRegion="polite">
            {full
              ? `You can add up to ${GROUP_LIMITS.maxMembersPerAdd} people at a time.`
              : chosen.size === 0
                ? 'Choose the people to add. Existing members are skipped.'
                : `${chosen.size} chosen`}
          </Text>
          {alert !== null ? (
            <InlineAlert variant="negative" title={alert.title}>
              {alert.detail}
            </InlineAlert>
          ) : null}
        </View>
      </View>
      <FlatList<UserSummary>
        data={state.items}
        extraData={chosen}
        keyExtractor={(person) => person.id}
        renderItem={({ item }) => (
          <ChoosablePerson person={item} chosen={chosen.has(item.id)} disabled={full && !chosen.has(item.id)} onPress={() => toggle(item)} />
        )}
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

function ChoosablePerson({ person, chosen, disabled, onPress }: { person: UserSummary; chosen: boolean; disabled: boolean; onPress: () => void }) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const job = jobLine(person);
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: chosen, disabled }}
      accessibilityLabel={[person.displayName, job].filter((part) => part !== null).join(', ')}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing[300],
        minHeight: theme.minTouchTarget,
        paddingVertical: spacing[200],
        paddingHorizontal: spacing[300],
        borderRadius: theme.cornerRadius.large,
        backgroundColor: pressed ? colors.gray[200] : 'transparent',
      })}
    >
      {/* Disabled (the limit is reached): Spectrum's disabled colours, and its disabled opacity for the avatar. */}
      <View style={{ opacity: disabled ? theme.opacity.disabled : 1 }}>
        <PersonAvatar person={person} size={44} />
      </View>
      <View style={{ flex: 1, gap: spacing[50] }}>
        <Text variant="titleSm" tone={disabled ? 'disabled' : 'default'}>
          {person.displayName}
        </Text>
        {job !== null ? <Text tone={disabled ? 'disabled' : 'subdued'}>{job}</Text> : null}
      </View>
      <View
        style={{
          width: theme.controlSize.medium,
          height: theme.controlSize.medium,
          borderRadius: theme.cornerRadius.small,
          borderWidth: theme.borderWidth[200],
          borderColor: disabled ? colors.disabledContent : chosen ? colors.neutralContent : colors.borderStrong,
          backgroundColor: chosen ? colors.neutralContent : 'transparent',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {chosen ? <Icon name="checkmark" color={colors.gray[25]} size={theme.controlSize.medium - 2 * theme.borderWidth[200]} /> : null}
      </View>
    </Pressable>
  );
}
