import { ActionButton, Button, ConversationListItem, ProgressCircle, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { useCallback, useMemo, type ReactElement } from 'react';
import { FlatList, View } from 'react-native';
import { EmptyState } from '@/components/EmptyState';
import { ErrorNotice } from '@/components/ErrorNotice';
import { Icon } from '@/components/Icon';
import { usePhotoSource } from '@/components/PersonAvatar';
import { Screen } from '@/components/Screen';
import { isListLoaded } from '@/lib/chat/conversations';
import { conversationRow, type ConversationRow } from '@/lib/chat/model';
import { useConversations } from '@/lib/chat/useConversations';
import { useApi, useSession } from '@/lib/session';
import { useNow } from '@/lib/useNow';

/**
 * The reader's conversations, latest activity first, a page at a time: pull to refresh, more at the
 * end of the list. Each row shows who it's with, the last message, when, and how many are unread;
 * the realtime stream moves rows to the top as messages arrive. "New chat" starts a one-to-one or a
 * group.
 */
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
        extraData={now}
        keyExtractor={(row) => row.id}
        renderItem={({ item }) => <ConversationListItem {...item} now={now} onPress={open} />}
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
