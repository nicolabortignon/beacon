import { CHAT_LIMITS, cannotSendReason, conversationTitle, threadStartNote, type Conversation } from '@beacon/core';
import { ActionButton, Button, ChatComposer, ChatThread, InlineAlert, ProgressCircle, Text, useTheme, type ActionSheetAction, type ChatMessage } from '@beacon/ui-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { Alert, KeyboardAvoidingView, Platform, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useActionSheet } from '@/components/ActionSheetHost';
import { ChatBody } from '@/components/chat/ChatBody';
import { ConversationTitle } from '@/components/chat/ConversationTitle';
import { EmptyState } from '@/components/EmptyState';
import { ErrorNotice } from '@/components/ErrorNotice';
import { Icon } from '@/components/Icon';
import { usePhotoSource } from '@/components/PersonAvatar';
import { endsSession, isProblem } from '@/lib/api';
import { leaveConversation } from '@/lib/chat/chatApi';
import { conversationsStore } from '@/lib/chat/conversations';
import { conversationAvatar, conversationMenuItems, emptyThreadText, type ConversationMenuItem } from '@/lib/chat/model';
import { SEND_FAILED_TITLE, chatOutbox, sendFailedAnnouncement } from '@/lib/chat/outbox';
import { useConversation } from '@/lib/chat/useConversation';
import { announce, showFailure } from '@/lib/feedback';
import { apiErrorMessage } from '@/lib/messages';
import { useApi, useSession } from '@/lib/session';
import { useDockedToastInset } from '@/lib/useDockedToastInset';
import { useKeyboardVisible } from '@/lib/useKeyboardVisible';
import { useNow } from '@/lib/useNow';

/** Said under the composer, and read out, once the reader has left or been removed while it was open. */
const NO_LONGER_IN_IT = 'You’re no longer in this conversation.';

/**
 * A conversation: its messages, oldest at the top and the latest by the composer, opening at the
 * first unread one; new ones arrive live and older ones load as the reader scrolls up. Messages show
 * at once as "Sending…", then "Sent"; one that couldn't go shows "Not sent" and "Try again". The
 * header shows who it's with (the other person's avatar, or a group's first three members') and its
 * name; its menu has "View profile" in a one-to-one, and "People", "Add people" (for its admins) and
 * "Leave conversation…" in a group. Someone added with only new messages is told so above the
 * oldest message (or in the empty state).
 */
export default function ConversationScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const { user } = useSession();
  const router = useRouter();
  const theme = useTheme();
  const { colors, spacing } = theme;
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const keyboardVisible = useKeyboardVisible();
  const showActionSheet = useActionSheet();
  const now = useNow();
  const userId = user?.id;
  const userName = user?.displayName;
  const reader = useMemo(() => (userId === undefined || userName === undefined ? null : { id: userId, displayName: userName }), [userId, userName]);
  const photoSource = usePhotoSource();
  const thread = useConversation(api, id, reader, { photoSource });
  const { conversation, removed } = thread;
  const title = conversation === null ? 'Chat' : conversationTitle(conversation);

  // Bodies never change for an id, so the renderer can stay the same function and rows aren't redrawn.
  const bodies = useRef(thread.bodies);
  bodies.current = thread.bodies;
  const renderBody = useCallback((message: ChatMessage) => <ChatBody body={bodies.current.get(message.id) ?? message.text} />, []);

  // A message that wasn't sent is read out, with why; one the server turned down is explained too.
  useEffect(
    () =>
      chatOutbox.onFailed(({ entry, failure }) => {
        if (entry.conversationId !== id || endsSession(failure.error)) return;
        announce(sendFailedAnnouncement(failure));
        if (!failure.retryable) Alert.alert(SEND_FAILED_TITLE, failure.reason, undefined, { cancelable: true });
      }),
    [id],
  );

  useEffect(() => {
    if (removed) announce(NO_LONGER_IN_IT);
  }, [removed]);

  const { failureOf, retry, discard } = thread;
  const onRetry = useCallback(
    (localId: string) => {
      const failure = failureOf(localId);
      if (failure === null || failure.retryable) {
        retry(localId);
        return;
      }
      showActionSheet({
        title: SEND_FAILED_TITLE,
        message: failure.reason,
        actions: [
          { key: 'retry', label: 'Try again', onPress: () => retry(localId) },
          {
            key: 'delete',
            label: 'Delete message',
            destructive: true,
            onPress: () => {
              discard(localId);
              announce('Message deleted.');
            },
          },
        ],
      });
    },
    [failureOf, retry, discard, showActionSheet],
  );

  const leave = useCallback(
    async (current: Conversation) => {
      if (userId === undefined) return;
      const result = await leaveConversation(api, current.id, userId);
      // Already gone counts as left.
      if (!result.ok && !isProblem(result.error, 'not_found')) {
        showFailure(`You couldn’t leave ${conversationTitle(current)}.`, result.error);
        return;
      }
      conversationsStore.dispatch({ type: 'removed', conversationId: current.id });
      announce(`You left ${conversationTitle(current)}.`);
      router.dismissTo('/chat');
    },
    [api, userId, router],
  );

  const openMenu = useCallback(() => {
    if (conversation === null) return;
    const other = conversation.kind === 'direct' ? conversation.members[0] : undefined;
    const confirmLeave = () =>
      Alert.alert(
        `Leave ${title}?`,
        'You’ll stop getting its messages, and you can only come back if someone adds you again.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Leave', style: 'destructive', onPress: () => void leave(conversation) },
        ],
        { cancelable: true },
      );
    const action = (item: ConversationMenuItem): ActionSheetAction => {
      switch (item) {
        case 'profile':
          return {
            key: item,
            label: 'View profile',
            onPress: () => {
              if (other !== undefined) router.push({ pathname: '/people/[id]', params: { id: other.user.id } });
            },
          };
        case 'people':
          return { key: item, label: 'People', accessibilityHint: 'Shows everyone in this conversation', onPress: () => router.push({ pathname: '/chat/[id]/people', params: { id: conversation.id } }) };
        case 'add-people':
          return {
            key: item,
            label: 'Add people',
            accessibilityHint: 'Opens a screen to choose people and whether they can read the chat’s history',
            onPress: () => router.push({ pathname: '/chat/[id]/add-people', params: { id: conversation.id } }),
          };
        case 'leave':
          return { key: item, label: 'Leave conversation…', destructive: true, accessibilityHint: 'Asks you to confirm first', onPress: confirmLeave };
      }
    };
    showActionSheet({ title, actions: conversationMenuItems(conversation, removed).map(action) });
  }, [conversation, removed, title, leave, router, showActionSheet]);

  // Changed only with the title, the avatars and the menu.
  const hasMenu = conversation !== null;
  const avatar = useMemo(() => (conversation === null ? null : conversationAvatar(conversation, photoSource)), [conversation, photoSource]);
  const options = useMemo(
    () => ({
      title,
      headerTitle: avatar !== null ? () => <ConversationTitle title={title} avatar={avatar} /> : undefined,
      headerRight: hasMenu
        ? () => (
            <ActionButton label="More actions" accessibilityHint="Opens a list of actions" onPress={openMenu}>
              <Icon name="more" color={colors.neutralContent} />
            </ActionButton>
          )
        : undefined,
    }),
    [title, avatar, hasMenu, openMenu, colors.neutralContent],
  );
  const header = <Stack.Screen options={options} />;

  if (thread.isLoading) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.backgroundBase, alignItems: 'center', paddingTop: spacing[600] }}>
        {header}
        <ProgressCircle label="Loading messages" />
      </View>
    );
  }

  if (thread.error !== null || conversation === null) {
    const error = thread.error;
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
          <>
            <Text variant="headingXs" accessibilityRole="header" style={{ marginBottom: spacing[200] }}>
              This conversation couldn’t be loaded
            </Text>
            <ErrorNotice error={error} onRetry={thread.reload} />
          </>
        )}
      </View>
    );
  }

  const disabledReason = removed ? NO_LONGER_IN_IT : (cannotSendReason(conversation) ?? undefined);
  const olderFailure = thread.olderError === null ? null : apiErrorMessage(thread.olderError);

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.backgroundBase }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? headerHeight : 0}
    >
      {header}
      {olderFailure !== null ? (
        <InlineAlert
          variant="negative"
          title="Older messages couldn’t be loaded"
          style={{ marginHorizontal: spacing[300], marginTop: spacing[200] }}
          action={
            <Button variant="secondary" onPress={thread.loadOlder}>
              Try again
            </Button>
          }
        >
          {olderFailure.detail}
        </InlineAlert>
      ) : null}
      {thread.messages.length === 0 ? (
        <View style={{ flex: 1 }}>
          <EmptyState icon="chat" {...emptyThreadText(conversation)} />
        </View>
      ) : (
        <ChatThread
          messages={thread.messages}
          now={now}
          onRetry={onRetry}
          onLoadOlder={thread.olderError === null ? thread.loadOlder : undefined}
          hasOlder={thread.hasOlder}
          isLoadingOlder={thread.isLoadingOlder}
          renderBody={renderBody}
          lastReadMessageId={thread.lastReadMessageId}
          startNote={threadStartNote(conversation) ?? undefined}
        />
      )}
      <ToastsAbove>
        <ChatComposer
          accessibilityLabel={`Message ${title}`}
          onSend={thread.send}
          maxLength={CHAT_LIMITS.messageMaxLength}
          isDisabled={removed || !conversation.viewer.canSend}
          disabledReason={disabledReason}
          // Clear of the home indicator while the keyboard is down; above the keyboard it needn't be.
          style={{ paddingBottom: (keyboardVisible ? 0 : insets.bottom) + spacing[100] }}
        />
      </ToastsAbove>
    </KeyboardAvoidingView>
  );
}

/** The composer's place: while it's there and the conversation is on show, toasts sit above it (and the keyboard, on iOS). */
function ToastsAbove({ children }: { children: ReactNode }) {
  const onLayout = useDockedToastInset();
  return <View onLayout={onLayout}>{children}</View>;
}
