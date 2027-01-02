import {
  CHAT_LIMITS,
  type Conversation,
  cannotSendReason,
  conversationTitle,
  threadStartNote
} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Content,
  Heading,
  IllustratedMessage,
  InlineAlert,
  LinkButton,
  ProgressCircle
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useInfiniteQuery, useQuery, useQueryClient} from '@tanstack/react-query';
import {useParams} from '@tanstack/react-router';
import {useCallback, useId, useMemo, useRef, useState} from 'react';
import {DocumentTitle} from '../app/DocumentTitle';
import {PageHeading} from '../app/PageHeading';
import {PageLayout} from '../app/PageLayout';
import {ConversationHeader} from '../chat/ConversationHeader';
import {discardMessage, outboxQuery, retryMessage, sendMessage} from '../chat/outbox';
import {threadContent} from '../chat/threadMessages';
import {useTypingNames, useTypingSignals} from '../chat/useChatPresence';
import {useMarkRead} from '../chat/useMarkRead';
import {useMessageAttachments} from '../chat/useMessageAttachments';
import {useThreadActions} from '../chat/useThreadActions';
import {AttachButton} from '../composer/attachments/AttachButton';
import {AttachmentTray} from '../composer/attachments/AttachmentTray';
import {LeaveGuard} from '../composer/attachments/LeaveGuard';
import {dropTarget} from '../composer/attachments/useFileDrop';
import {
  CHAT_REFRESH_MS,
  conversationQuery,
  messagesQuery,
  newestMessage
} from '../lib/chat';
import {errorMessage} from '../lib/errors';
import {problemOf} from '../lib/http';
import {useCurrentUser} from '../lib/session';
import {useLivePollInterval} from '../live';
import {BeaconMarkdown} from '../posts/BeaconMarkdown';
import {PostMedia} from '../posts/media/PostMedia';
import {announce} from '../ui/announce';
import {CHAT_MEDIA_WIDTH, ChatComposer, type ChatMessage, ChatThread} from '../ui/chat';
import {pageInset} from '../ui/layout' with {type: 'macro'};

const centred = style({display: 'flex', flexGrow: 1, justifyContent: 'center', padding: 32});

/** A message's images: posts' grid, as wide as a bubble allows and no taller. */
const MESSAGE_IMAGE_SIZE = {maxWidth: CHAT_MEDIA_WIDTH, maxHeight: CHAT_MEDIA_WIDTH};

/*
 * The conversation page's column.
 * - S2 gap (S2 1.9.0): S2 has no layout for a page that fills the window (its guidance, and
 *   Beacon's layout rule 1, have pages scroll as one unit; a chat is the one exception).
 * - Composes: `ConversationHeader`, Aston's `ChatThread` and `ChatComposer` blocks (messages'
 *   images and files through posts' `PostMedia`), S2 `InlineAlert`, `ProgressCircle`,
 *   `IllustratedMessage`.
 * - Tokens: gap 12, the page's inset (16, 32 from md). No cap: the thread takes the width (beside
 *   the list from 1280px, chat/ChatLayout.tsx) and its bubbles stop at the readable measure.
 * - Behaviour: the route asks the app frame for the window's height (`staticData.fillsWindow`,
 *   see AppShell); the header and composer take what they need and the thread, which scrolls
 *   inside itself, the rest. Files dragged over the thread or the composer outline them (posts'
 *   `useFileDrop`, not S2's `DropZone`: S2 1.9.0 draws its dashed border and 24px padding always,
 *   and its `styles` can't take them off, so it would frame the conversation for good; React
 *   Aria's `DropZone` adds a tab stop for what the attach button and pasting already do).
 *   Keyboard order: breadcrumbs, menu, "Skip to message box" (shown while focused), thread, the
 *   composer's tray, attach button, field, Send.
 * - Exit: an S2 full-height page layout.
 */
const page = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  flexGrow: 1,
  minHeight: 0,
  width: 'full',
  boxSizing: 'border-box',
  ...pageInset(),
  paddingTop: {default: 12, md: 16},
  paddingBottom: 12
});

// The thread and the composer: files dropped anywhere on them are attached.
const conversationBody = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  flexGrow: 1,
  minHeight: 0,
  borderRadius: 'lg'
});

const threadArea = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  flexGrow: 1,
  minHeight: 0
});

/**
 * One conversation: its messages, live, who is typing, and the composer, which says when the
 * reader is typing. It fills the window below the header, the thread scrolling inside it. Only members can open it: anyone else, and anyone who has left
 * or been removed, is told it isn't available.
 */
export function ConversationPage() {
  const {id} = useParams({from: '/shell/chat/$id'});
  const conversation = useQuery(conversationQuery(id));

  if (conversation.isPending) {
    return (
      <PageLayout title="Chat" heading="Loading conversation…">
        <ProgressCircle isIndeterminate aria-label="Loading conversation" />
      </PageLayout>
    );
  }
  if (conversation.isError) {
    // Not a member (never, or no longer) and no such conversation both answer 404.
    const notFound = problemOf(conversation.error)?.status === 404;
    return (
      <div className={centred}>
        <DocumentTitle page={notFound ? 'Conversation not found' : 'Conversation unavailable'} />
        <IllustratedMessage>
          <PageHeading>
            {notFound
              ? 'This conversation isn’t available'
              : 'This conversation couldn’t be loaded'}
          </PageHeading>
          <Content>
            {notFound
              ? 'You may have left it or been removed, or the link is wrong.'
              : errorMessage(conversation.error)}
          </Content>
          <ButtonGroup>
            {notFound ? (
              <LinkButton href="/chat" variant="secondary">
                Go to Chat
              </LinkButton>
            ) : (
              <Button variant="secondary" onPress={() => void conversation.refetch()}>
                Try again
              </Button>
            )}
          </ButtonGroup>
        </IllustratedMessage>
      </div>
    );
  }
  return <OpenConversation key={id} conversation={conversation.data} />;
}

function OpenConversation({conversation}: {conversation: Conversation}) {
  const {id} = conversation;
  const queryClient = useQueryClient();
  const user = useCurrentUser();
  const reader = useMemo(
    () => ({id: user?.id ?? '', displayName: user?.displayName ?? ''}),
    [user?.id, user?.displayName]
  );
  const title = conversationTitle(conversation);
  const refetchInterval = useLivePollInterval(CHAT_REFRESH_MS);
  const messages = useInfiniteQuery({...messagesQuery(id), refetchInterval});
  const outbox = useQuery(outboxQuery(queryClient, id)).data;
  const content = useMemo(
    () => threadContent(messages.data, outbox, reader),
    [messages.data, outbox, reader]
  );
  // Where the unread line goes, as it was when the conversation opened; it stays put while the
  // page is open, as messages are marked read. Nothing when nothing was unread then.
  const [lastReadAtOpen] = useState(() =>
    conversation.unreadCount > 0 ? (conversation.lastReadMessageId ?? undefined) : undefined
  );
  const newest = newestMessage(messages.data);
  const canSend = conversation.viewer.canSend;
  const media = useMessageAttachments({isDisabled: !canSend});
  const field = useRef<HTMLTextAreaElement>(null);
  const fieldId = useId();
  const backToField = useCallback(() => field.current?.focus(), []);
  const discard = useCallback(
    (messageId: string) => {
      if (discardMessage(queryClient, id, messageId)) announce('Message discarded.');
    },
    [queryClient, id]
  );
  // The thread's callbacks change only with its messages, so what changes beside it (a file
  // uploading, a character typed) doesn't draw every message again.
  const retry = useCallback(
    (messageId: string) => void retryMessage(queryClient, id, messageId),
    [queryClient, id]
  );
  const {fetchNextPage} = messages;
  const loadOlder = useCallback(() => void fetchNextPage(), [fetchNextPage]);
  const {blocks, attachments: messageMedia} = content;
  const renderBody = useCallback(
    (message: ChatMessage) => <BeaconMarkdown blocks={blocks.get(message.id) ?? []} />,
    [blocks]
  );
  const renderAttachments = useCallback(
    (message: ChatMessage) => (
      <PostMedia attachments={messageMedia.get(message.id) ?? []} imageSize={MESSAGE_IMAGE_SIZE} />
    ),
    [messageMedia]
  );
  useMarkRead(id, {
    newest: newest && {id: newest.id, isOwn: newest.author.id === reader.id},
    lastReadMessageId: conversation.lastReadMessageId
  });
  const hasFiles = media.attachments.items.length > 0;
  // Who is typing here, for the thread's line, and the reader's own signals (Betelgeuse).
  const typingNames = useTypingNames(conversation);
  const typing = useTypingSignals(id);
  const actions = useThreadActions({
    conversation,
    content,
    reader,
    // Rejects when the page fails, so finding a quoted message can say so.
    loadOlder: () => messages.fetchNextPage({throwOnError: true})
  });

  return (
    <div className={page}>
      <DocumentTitle page={title} />
      <ConversationHeader conversation={conversation} />
      <div
        className={media.drop.isDropTarget ? `${conversationBody} ${dropTarget}` : conversationBody}
        {...media.drop.dropProps}>
        <div className={threadArea}>
          {messages.isFetchNextPageError && (
            <InlineAlert variant="negative">
              <Heading>Older messages couldn’t be loaded</Heading>
              <Content>
                {errorMessage(messages.error)}{' '}
                <Button variant="secondary" onPress={() => void messages.fetchNextPage()}>
                  Try again
                </Button>
              </Content>
            </InlineAlert>
          )}
          {messages.data ? (
            // Drawn once the newest messages are here, so it opens at the unread line (or the
            // latest message) and doesn't announce what was already there. It stays when older
            // messages fail to load.
            <ChatThread
              messages={content.messages}
              aria-label={`Messages in ${title}`}
              lastReadMessageId={lastReadAtOpen}
              onLoadOlder={messages.hasNextPage ? loadOlder : undefined}
              isLoadingOlder={messages.isFetchingNextPage}
              startNote={threadStartNote(conversation) ?? undefined}
              typingNames={typingNames}
              onRetry={retry}
              onDiscard={discard}
              renderBody={renderBody}
              renderAttachments={renderAttachments}
              {...actions.thread}
              composerId={canSend ? fieldId : undefined}
            />
          ) : messages.isError ? (
            <InlineAlert variant="negative">
              <Heading>Messages couldn’t be loaded</Heading>
              <Content>
                {errorMessage(messages.error)}{' '}
                <Button variant="secondary" onPress={() => void messages.refetch()}>
                  Try again
                </Button>
              </Content>
            </InlineAlert>
          ) : (
            <div className={centred}>
              <ProgressCircle isIndeterminate aria-label="Loading messages" />
            </div>
          )}
        </div>
        <ChatComposer
          ref={field}
          id={fieldId}
          aria-label={`Message ${title}`}
          onSend={text => {
            void sendMessage(queryClient, id, text, media.attachments.attachments(), {
              replyTo: actions.replyTo
            });
            // The uploads now belong to the message, and the reply has gone.
            media.attachments.reset();
            actions.replySent();
          }}
          onTyping={canSend ? typing.start : undefined}
          onTypingStop={typing.stop}
          maxLength={CHAT_LIMITS.messageMaxLength}
          isDisabled={!canSend}
          disabledReason={cannotSendReason(conversation) ?? undefined}
          attach={canSend ? <AttachButton media={media} /> : undefined}
          tray={
            <AttachmentTray
              attachments={media.attachments}
              limitNoteId={media.limitNoteId}
              onEmptied={backToField}
              what="message"
            />
          }
          hasAttachments={media.attachments.items.length > 0}
          sendBlockedReason={media.sendBlockedReason}
          onPasteFiles={media.attachments.add}
          {...actions.composer}
        />
      </div>
      {actions.dialogs}
      {/* Files attached and not sent, or an edit not saved: another page, another conversation or
          signing out asks first ("Leave without sending?" for files, which it deletes, or
          "Discard changes?"), and going drops them. Staying keeps everything. */}
      <LeaveGuard
        what={hasFiles ? 'message' : 'edit'}
        when={hasFiles || actions.hasUnsavedEdit}
        asksOn="path"
        hasFailed={false}
        onLeave={media.attachments.abandon}
      />
    </div>
  );
}
