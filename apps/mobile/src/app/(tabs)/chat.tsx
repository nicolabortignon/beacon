import { ActionButton, Button, ConversationListItem, ProgressCircle, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState, type ReactElement } from 'react';
import { FlatList, View, type ListViewToken } from 'react-native';
import { EmptyState } from '@/components/EmptyState';
import { ErrorNotice } from '@/components/ErrorNotice';
import { Icon } from '@/components/Icon';
import { usePhotoSource } from '@/components/PersonAvatar';
import { Screen } from '@/components/Screen';
import { isListLoaded } from '@/lib/chat/conversations';
import { conversationRow, type ConversationRow } from '@/lib/chat/model';
import { useActivePeople, usePresenceWatch } from '@/lib/chat/useChatPresence';
import { useConversations } from '@/lib/chat/useConversations';
import { useApi, useSession } from '@/lib/session';
import { useNow } from '@/lib/useNow';

/**
 * The reader's conversations, latest activity first, a page at a time: pull to refresh, more at the
 * end of the list. Each row shows who it's with, the last message, when, and how many are unread;
 * the realtime stream moves rows to the top as messages arrive. "New chat" starts a one-to-one or a
 * group. A one-to-one whose other person is active in Beacon shows a dot on their avatar, and says
 * "active now" to screen readers (Betelgeuse): the people in the rows on screen are watched.
 */
/** A row counts as on screen once a little of it shows, so its dot is ready as it scrolls in. */
const VIEWABILITY = { itemVisiblePercentThreshold: 10 };

/** A one-to-one row's other person, whose presence its avatar shows; none for a group. */
function directPerson(row: ConversationRow): string[] {
  return row.memberCount === undefined && row.avatarId !== undefined ? [row.avatarId] : [];
}

export default function ChatScreen() {
  const api = useApi();
  const { user } = useSession();
  const router = useRouter();
  const { colors, spacing } = useTheme();
  const now = useNow();
  const { state, refresh, loadMore, retry } = useConversations(api);
  const myId = user?.id ?? null;
  const photoSource = usePhotoSource();
  const rows = useMemo(() => state.items.map((conversation) => conversationRow(conversation, myId, photoSource)), [state.items, myId, photoSource]);

  // Presence (Betelgeuse): the other people of the one-to-ones on screen, top first.
  const [visible, setVisible] = useState<readonly string[]>([]);
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ListViewToken[] }) => {
    const next = viewableItems.flatMap(({ item }) => directPerson(item as ConversationRow));
    // Scrolling past groups changes nothing to watch, nor to draw.
    setVisible((current) => (current.join(',') === next.join(',') ? current : next));
  }).current;
  usePresenceWatch('chat-list', visible);
  const active = useActivePeople();

  const open = useCallback((id: string) => router.push({ pathname: '/chat/[id]', params: { id } }), [router]);
  const startNew = useCallback(() => router.push('/chat/new'), [router]);

  const loaded = isListLoaded(state);
  let empty: ReactElement | undefined;
  if (!loaded && state.status === 'loading') {
    empty = (
      <View style={{ paddingVertical: spacing[600], alignItems: 'center' }}>
        <ProgressCircle label="Loading your conversations" />
      </View>
    );
  } else if (!loaded && state.error !== null) {
    empty = <ErrorNotice error={state.error} onRetry={retry} style={{ marginTop: spacing[300], marginHorizontal: spacing[300] }} />;
  } else if (loaded) {
    empty = (
      <View style={{ minHeight: 320 }}>
        <EmptyState icon="chat" title="No conversations yet" description="Start one with New chat, or with Message on a colleague’s profile.">
          <Button variant="secondary" fillStyle="outline" onPress={startNew} accessibilityHint="Choose people to chat with">
            New chat
          </Button>
        </EmptyState>
      </View>
    );
  }

  const footer =
    state.request === 'load-more' && state.status === 'loading' ? (
      <View style={{ paddingVertical: spacing[400], alignItems: 'center' }}>
        <ProgressCircle label="Loading more conversations" />
      </View>
    ) : loaded && state.status === 'error' && state.error !== null && rows.length > 0 ? (
      <ErrorNotice error={state.error} onRetry={retry} style={{ marginTop: spacing[300], marginHorizontal: spacing[300] }} />
    ) : undefined;

  return (
    <Screen
      title="Chat"
      headerAction={
        <ActionButton label="New chat" accessibilityHint="Choose people to chat with" onPress={startNew}>
          <Icon name="compose" color={colors.neutralContent} />
        </ActionButton>
      }
    >
      <FlatList<ConversationRow>
        data={rows}
        extraData={[now, active]}
        keyExtractor={(row) => row.id}
        renderItem={({ item }) => <ConversationListItem {...item} isActive={directPerson(item).some((userId) => active.has(userId))} now={now} onPress={open} />}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={VIEWABILITY}
        ListEmptyComponent={empty}
        ListFooterComponent={footer}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        refreshing={state.request === 'refresh' && state.status === 'loading'}
        onRefresh={refresh}
        // The rows pad themselves: their text lines up with the title.
        style={{ marginHorizontal: -spacing[300] }}
        contentContainerStyle={{ paddingTop: spacing[200], paddingBottom: spacing[500] }}
      />
    </Screen>
  );
}
