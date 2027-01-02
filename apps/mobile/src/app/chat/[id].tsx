import { CHAT_LIMITS, cannotSendReason, conversationTitle, threadStartNote, type Conversation, type ReactionType } from '@beacon/core';
import {
  ActionButton,
  Button,
  ChatComposer,
  ChatThread,
  InlineAlert,
  ProgressCircle,
  Text,
  useShowToast,
  useTheme,
  type ActionSheetAction,
  type ChatAttachmentsContext,
  type ChatMessage,
} from '@beacon/ui-native';
import * as Clipboard from 'expo-clipboard';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Alert, KeyboardAvoidingView, Platform, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useActionSheet } from '@/components/ActionSheetHost';
import { ChatAttachments } from '@/components/chat/ChatAttachments';
import { ChatBody } from '@/components/chat/ChatBody';
import { ConversationTitle } from '@/components/chat/ConversationTitle';
import { AttachButton } from '@/components/composer/AttachButton';
import { ComposerAttachments } from '@/components/composer/ComposerAttachments';
import { ReactionPicker } from '@/components/engagement/ReactionPicker';
import { EmptyState } from '@/components/EmptyState';
import { ErrorNotice } from '@/components/ErrorNotice';
import { Icon } from '@/components/Icon';
import { useReportSheet } from '@/components/moderation/ReportSheet';
import { usePhotoSource } from '@/components/PersonAvatar';
import { endsSession, isProblem, type ApiError } from '@/lib/api';
import { nativeAttachmentDeps } from '@/lib/attachments/native';
import { useComposerAttachments } from '@/lib/attachments/useComposerAttachments';
import {
  ACTION_ANNOUNCEMENTS,
  DELETE_MESSAGE_COPY,
  DISCARD_EDIT_COPY,
  actionFailure,
  chatMessageActions,
  copyableText,
  reactionAnnouncement,
  reactionPickerMessage,
  reactionsRoute,
  type MessageAction,
} from '@/lib/chat/actions';
import { outgoingAttachments, sendBlockedReason } from '@/lib/chat/attachments';
import { leaveConversation } from '@/lib/chat/chatApi';
import {
  actionsWhileComposing,
  checkedComposeMode,
  composeModeReducer,
  composerEdit,
  composerReply,
  endedModeNotice,
  pendingReplyOf,
  type ComposeMode,
} from '@/lib/chat/composeMode';
import { conversationsStore } from '@/lib/chat/conversations';
import { conversationAvatar, conversationMenuItems, emptyThreadText, type ConversationMenuItem } from '@/lib/chat/model';
import { SEND_FAILED_TITLE, chatOutbox, sendFailedAnnouncement } from '@/lib/chat/outbox';
import { useActivePeople, usePresenceWatch } from '@/lib/chat/useChatPresence';
import { useTypingNames, useTypingSignals, useTypists } from '@/lib/chat/useChatTyping';
import { useConversation } from '@/lib/chat/useConversation';
import { announce, focusForScreenReader, showFailure } from '@/lib/feedback';
import { showsImages, useChatImageMemory } from '@/lib/media/chatImageMemory';
import { apiErrorMessage } from '@/lib/messages';
import { useApi, useSession } from '@/lib/session';
import { systemConfirmsCopy } from '@/lib/toast';
import { useDockedToastInset } from '@/lib/useDockedToastInset';
import { useKeyboardVisible } from '@/lib/useKeyboardVisible';
import { useNow } from '@/lib/useNow';

/** Said under the composer, and read out, once the reader has left or been removed while it was open. */
const NO_LONGER_IN_IT = 'You’re no longer in this conversation.';

/** Read out when a reply's quoted message isn't in the pages looked through. */
const QUOTE_NOT_FOUND = 'The quoted message is further back than the messages loaded.';

/** An action's failure, in the platform's alert (as a send's), with the server's reason. */
function alertFailure(action: MessageAction, error: ApiError) {
  const failure = actionFailure(action, error);
  if (failure === null) return;
  announce(`${failure.title}. ${failure.message}`);
  Alert.alert(failure.title, failure.message, undefined, { cancelable: true });
}

/**
 * A conversation: its messages, oldest at the top and the latest by the composer, opening at the
 * first unread one; new ones arrive live and older ones load as the reader scrolls up. Messages show
 * at once as "Sending…", then "Sent"; one that couldn't go shows "Not sent" and "Try again". Their
 * images and files show under them (images kept in memory only, emptied when the screen closes; once
 * the reader is removed, they stop showing and each bubble says what it had). The composer attaches
 * up to 10 photos and files, as the post composer does: they upload as they're picked, Send waits
 * for them, and a message may be only attachments. The header shows who it's with (the other
 * person's avatar, or a group's first three members') and its name; its menu has "View profile" in a
 * one-to-one, and "People", "Add people" (for its admins) and "Leave conversation…" in a group.
 * Someone added with only new messages is told so above the oldest message (or in the empty state).
 *
 * Typing and presence (Betelgeuse): the composer tells the others while the reader writes (and that
 * they stopped, when the field is emptied, the message sent, the screen left or the app put in the
 * background), and "Ada Lovelace is typing…" shows under the last message while others do, its
 * place kept so the messages don't move. A one-to-one's header says "Active now" while the other
 * person is active in Beacon.
 *
 * Message actions (Bellatrix): a long press on a message, or its accessibility actions, offers Reply,
 * React, Edit, Delete, Copy text and Report, as the message allows. Reply puts the composer in reply
 * mode; React opens posts' reaction picker, and reaction chips toggle the reader's reaction (a long
 * press on one shows who reacted); Edit puts the message's text in the composer to save; Delete asks
 * first, then shows the tombstone at once. Failures are explained in the platform's alert, and the
 * reader's own actions are read out.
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
  const showToast = useShowToast();
  const openReport = useReportSheet();
  const thread = useConversation(api, id, reader, {
    photoSource,
    onReacted: (reaction) => announce(reactionAnnouncement(reaction)),
    onReactionFailed: (error) => alertFailure('react', error),
  });
  const { conversation, removed, messageById } = thread;
  const title = conversation === null ? 'Chat' : conversationTitle(conversation);

  // Typing (Betelgeuse): where the reader may send and there's a message already (the server shows
  // nobody typing in an empty conversation, which would tell the other person it was opened).
  const typingEnabled = conversation !== null && !removed && conversation.viewer.canSend && thread.messages.length > 0;
  const { onTyping, onTypingStop } = useTypingSignals(id, typingEnabled);
  const typists = useTypists(id);
  const typingNames = useTypingNames(api, conversation, thread.messages, typists);
  // Presence: a one-to-one's other person, in the header.
  const otherPerson = conversation?.kind === 'direct' ? conversation.members[0]?.user.id : undefined;
  usePresenceWatch(`conversation:${id}`, useMemo(() => (otherPerson === undefined ? [] : [otherPerson]), [otherPerson]));
  const otherActive = useActivePeople().has(otherPerson ?? '') && !removed;

  // Replying to a message or editing one: the composer's mode, ended when its message goes. A reply
  // whose message was deleted says so (in a toast, which screen readers hear); what was written stays.
  const [storedMode, dispatchMode] = useReducer(composeModeReducer, { kind: 'new' });
  const mode = checkedComposeMode(storedMode, messageById);
  const noticed = useRef<ComposeMode | null>(null);
  useEffect(() => {
    if (mode === storedMode) return;
    const notice = endedModeNotice(storedMode, messageById);
    if (notice !== null && noticed.current !== storedMode) showToast('neutral', notice);
    noticed.current = storedMode;
    dispatchMode({ type: 'done' });
  }, [mode, storedMode, messageById, showToast]);
  // The message whose reaction is being chosen in the picker; kept while the picker slides away,
  // since the choice is passed on once it has gone.
  const [reactingTo, setReactingTo] = useState<string | null>(null);
  const [pickerVisible, setPickerVisible] = useState(false);

  // Bodies never change for an id, so the renderer can stay the same function and rows aren't redrawn.
  const bodies = useRef(thread.bodies);
  bodies.current = thread.bodies;
  const renderBody = useCallback((message: ChatMessage) => <ChatBody body={bodies.current.get(message.id) ?? message.text} />, []);
  // Nor do attachments: a message's are the same until it's deleted, and then it isn't asked.
  const attachmentsById = useRef(thread.attachments);
  attachmentsById.current = thread.attachments;
  const renderAttachments = useCallback((message: ChatMessage, context: ChatAttachmentsContext) => {
    const attachments = attachmentsById.current.get(message.id);
    if (attachments === undefined) return null;
    // A long press on any of them opens the message's actions; the first stands for the message when nothing else of it shows.
    return (
      <ChatAttachments
        attachments={attachments}
        label={context.label}
        isOwn={message.isOwn}
        onLongPress={context.onLongPress}
        accessibilityActions={context.accessibilityActions}
        onAccessibilityAction={context.onAccessibilityAction}
        focusRef={context.focusRef}
      />
    );
  }, []);
  // Chat images are in memory only: emptied when the screen closes, or once the reader is removed.
  useChatImageMemory(showsImages(thread.attachments), removed);

  // Photos and files for the next message, uploaded as they're picked, as the post composer does.
  const composerAttachments = useComposerAttachments(api, nativeAttachmentDeps);
  // The last one removed: screen-reader focus goes back to the message field.
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const focusField = useCallback(() => focusForScreenReader(field.current), []);
  const { items: attachmentItems, summary: uploads, clearSent } = composerAttachments;
  const { send: sendMessage } = thread;
  const replyTo = pendingReplyOf(mode, messageById);
  const send = useCallback(
    (text: string) => {
      // Send waits until every upload has finished, so all of them go; the outbox has them now.
      const outgoing = outgoingAttachments(attachmentItems);
      sendMessage(text, outgoing, replyTo);
      if (attachmentItems.length > 0) clearSent();
      if (replyTo !== null) dispatchMode({ type: 'done' });
    },
    [attachmentItems, clearSent, sendMessage, replyTo],
  );

  // Message actions. What each message offers follows the clock (editing stops after 24 hours), and
  // the composer: no Reply or Edit while a message is edited.
  const canAct = conversation !== null && userId !== undefined;
  const actionsFor = useCallback(
    (message: ChatMessage) =>
      conversation === null || userId === undefined
        ? {}
        : actionsWhileComposing(chatMessageActions(messageById.get(message.id), conversation, userId, now, { removed }), mode),
    [conversation, userId, messageById, now, removed, mode],
  );
  const onReply = useCallback((messageId: string) => dispatchMode({ type: 'reply', messageId }), []);
  const onEdit = useCallback((messageId: string) => dispatchMode({ type: 'edit', messageId }), []);
  const { react, remove, edit, findMessage } = thread;
  const onReact = useCallback((messageId: string, type: string | null) => react(messageId, type as ReactionType | null), [react]);
  const onAddReaction = useCallback((messageId: string) => {
    setReactingTo(messageId);
    setPickerVisible(true);
  }, []);
  const onShowReactions = useCallback(
    (messageId: string) => {
      const message = messageById.get(messageId);
      if (message !== undefined) router.push(reactionsRoute(id, message));
    },
    [messageById, router, id],
  );
  const onDelete = useCallback(
    (messageId: string) =>
      Alert.alert(
        DELETE_MESSAGE_COPY.title,
        DELETE_MESSAGE_COPY.message,
        [
          { text: DELETE_MESSAGE_COPY.cancel, style: 'cancel' },
          {
            text: DELETE_MESSAGE_COPY.confirm,
            style: 'destructive',
            onPress: () => {
              void remove(messageId).then((result) => {
                if (result.ok) announce(ACTION_ANNOUNCEMENTS.deleted);
                else alertFailure('delete', result.error);
              });
            },
          },
        ],
        { cancelable: true },
      ),
    [remove],
  );
  const onCopy = useCallback(
    (messageId: string) => {
      // Messages still on their way have bodies too; a tombstone's is empty, with nothing to copy.
      const text = copyableText(bodies.current.get(messageId));
      if (text === null) return;
      Clipboard.setStringAsync(text).then(
        // Android 13 and later show what was copied themselves.
        () => (systemConfirmsCopy(Platform.OS, Platform.Version) ? announce(ACTION_ANNOUNCEMENTS.copied) : showToast('positive', ACTION_ANNOUNCEMENTS.copied)),
        () => showToast('negative', 'Couldn’t copy the text'),
      );
    },
    [showToast],
  );
  const onReport = useCallback((messageId: string) => openReport({ kind: 'message', conversationId: id, id: messageId }), [openReport, id]);
  const onOpenQuote = useCallback(
    async (targetId: string) => {
      const found = await findMessage(targetId);
      if (!found) {
        announce(QUOTE_NOT_FOUND);
        showToast('neutral', QUOTE_NOT_FOUND);
      }
      return found;
    },
    [findMessage, showToast],
  );

  // The composer's reply and edit modes.
  const reply = useMemo(() => {
    const bar = composerReply(mode, messageById, userId ?? null);
    return bar === null ? null : { ...bar, onCancel: () => dispatchMode({ type: 'done' }) };
  }, [mode, messageById, userId]);
  const editing = composerEdit(mode, messageById);
  const editMessageId = mode.kind === 'edit' ? mode.messageId : null;
  const saveEdit = useCallback(
    (text: string) => {
      if (editMessageId === null) return;
      const original = messageById.get(editMessageId);
      // The same text again changes nothing: there's nothing to send.
      if (original !== undefined && original.body.trim() === text) {
        dispatchMode({ type: 'done' });
        return;
      }
      const messageId = editMessageId;
      dispatchMode({ type: 'saving', messageId });
      void edit(messageId, text).then((result) => {
        // Only that edit ends: the reader may have cancelled it and started replying meanwhile.
        if (result.ok) {
          dispatchMode({ type: 'saved', messageId });
          announce(ACTION_ANNOUNCEMENTS.edited);
        } else {
          dispatchMode({ type: 'save-failed', messageId });
          alertFailure('edit', result.error);
        }
      });
    },
    [editMessageId, messageById, edit],
  );
  const cancelEdit = useCallback((hasChanges: boolean) => {
    if (!hasChanges) {
      dispatchMode({ type: 'done' });
      return;
    }
    Alert.alert(
      DISCARD_EDIT_COPY.title,
      undefined,
      [
        { text: DISCARD_EDIT_COPY.cancel, style: 'cancel' },
        { text: DISCARD_EDIT_COPY.confirm, style: 'destructive', onPress: () => dispatchMode({ type: 'done' }) },
      ],
      { cancelable: true },
    );
  }, []);
  const editMode = useMemo(() => (editing === null ? null : { ...editing, onSave: saveEdit, onCancel: cancelEdit }), [editing, saveEdit, cancelEdit]);
  // Undefined once that message is deleted (or gone): the picker closes, and sends nothing.
  const reactingMessage = reactionPickerMessage(messageById, reactingTo);
  useEffect(() => {
    if (pickerVisible && reactingMessage === undefined) setPickerVisible(false);
  }, [pickerVisible, reactingMessage]);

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
      headerTitle: avatar !== null ? () => <ConversationTitle title={title} avatar={avatar} isActive={otherActive} /> : undefined,
      headerRight: hasMenu
        ? () => (
            <ActionButton label="More actions" accessibilityHint="Opens a list of actions" onPress={openMenu}>
              <Icon name="more" color={colors.neutralContent} />
            </ActionButton>
          )
        : undefined,
    }),
    [title, avatar, otherActive, hasMenu, openMenu, colors.neutralContent],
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
  const canCompose = !removed && conversation.viewer.canSend;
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
          typingNames={removed ? undefined : typingNames}
          reservesTypingLine={typingEnabled}
          onRetry={onRetry}
          onLoadOlder={thread.olderError === null ? thread.loadOlder : undefined}
          hasOlder={thread.hasOlder}
          isLoadingOlder={thread.isLoadingOlder}
          renderBody={renderBody}
          // No longer in it: no images or files, and each message's bubble says what it had ("Photo").
          renderAttachments={removed ? undefined : renderAttachments}
          lastReadMessageId={thread.lastReadMessageId}
          actionsFor={canAct ? actionsFor : undefined}
          onReply={onReply}
          onAddReaction={onAddReaction}
          onReact={onReact}
          onShowReactions={onShowReactions}
          onEdit={onEdit}
          onDelete={onDelete}
          onCopy={onCopy}
          onReport={onReport}
          onOpenQuote={onOpenQuote}
          sheetBottomInset={insets.bottom}
          startNote={threadStartNote(conversation) ?? undefined}
        />
      )}
      <ReactionPicker
        visible={pickerVisible && reactingMessage !== undefined}
        current={reactingMessage?.reactions.viewerReaction ?? null}
        onChoose={(reaction) => {
          if (reactingTo !== null && reactingMessage !== undefined) react(reactingTo, reaction);
        }}
        onClose={() => setPickerVisible(false)}
        subject={reactingMessage === undefined ? 'Message' : reactingMessage.author.id === userId ? 'Your message' : `Message from ${reactingMessage.author.displayName}`}
      />
      <ToastsAbove>
        <ChatComposer
          accessibilityLabel={`Message ${title}`}
          onSend={send}
          onTyping={onTyping}
          onTypingStop={onTypingStop}
          maxLength={CHAT_LIMITS.messageMaxLength}
          isDisabled={!canCompose}
          disabledReason={disabledReason}
          leadingAction={canCompose ? <AttachButton attachments={composerAttachments} target="message" /> : undefined}
          // Kept while empty (it draws nothing then), so removing the last one can send focus back to the field.
          attachments={canCompose ? <ComposerAttachments attachments={composerAttachments} target="message" onEmptied={focusField} /> : undefined}
          hasAttachments={uploads.done > 0}
          sendBlockedReason={sendBlockedReason(uploads)}
          reply={canCompose ? reply : null}
          edit={canCompose ? editMode : null}
          ref={field}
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
