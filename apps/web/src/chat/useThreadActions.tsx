import {
  attachmentSummary,
  canReport,
  type Conversation,
  type ConversationMessage,
  type ConversationMessageQuote,
  messageActions,
  type UserSummary
} from '@beacon/core';
import {DialogContainer} from '@react-spectrum/s2';
import {useQueryClient} from '@tanstack/react-query';
import {type ReactNode, useEffect, useRef, useState} from 'react';
import {chatApi, chatKeys, type MessagesData} from '../lib/chat';
import {toast} from '../lib/toast';
import {announce} from '../ui/announce';
import {ReportDialog} from '../moderation/ReportDialog';
import {WhoReactedDialog} from '../posts/engagement/ReactionSummary';
import {
  type ChatComposerProps,
  type ChatMessage,
  type ChatMessageActions,
  type ChatThreadProps,
  spokenContent
} from '../ui/chat';
import {excerptOf} from './body';
import {deleteMessage, editMessage, findMessage, reactToMessage} from './messageActions';
import type {ThreadContent} from './threadMessages';

const NO_ACTIONS: ChatMessageActions = {
  canReply: false,
  canReact: false,
  canEdit: false,
  canDelete: false
};

/** The quote of `message` a reply to it carries while it's on its way, as the reader sees it. */
function quoteOf(message: ConversationMessage): ConversationMessageQuote {
  return {
    state: 'visible',
    id: message.id,
    author: message.author,
    excerpt: excerptOf(message),
    attachmentCount: message.attachments.length
  };
}

export interface ThreadActions {
  /** What ChatThread takes for reacting, replying, editing, deleting, copying and reporting. */
  thread: Pick<
    ChatThreadProps,
    | 'actionsFor'
    | 'onReply'
    | 'onReact'
    | 'onEdit'
    | 'onDelete'
    | 'onCopyText'
    | 'onShowReactions'
    | 'onReport'
    | 'onFindMessage'
  >;
  /** What ChatComposer takes for its reply and edit modes. */
  composer: Pick<
    ChatComposerProps,
    | 'replyingTo'
    | 'onCancelReply'
    | 'editing'
    | 'onSaveEdit'
    | 'onCancelEdit'
    | 'onEditChanged'
    | 'onEditLast'
  >;
  /** An edit whose text differs from the message's and isn't being saved: leaving asks first. */
  hasUnsavedEdit: boolean;
  /** The quote of the message being answered, for the message being sent. */
  replyTo: ConversationMessageQuote | null;
  /** The reply has gone: the composer stops answering. */
  replySent: () => void;
  /** "Who reacted" and "Report this message?", to render beside the thread. */
  dialogs: ReactNode;
}

/**
 * Atria's side of Bellatrix's message actions for one open conversation: what the reader may do
 * with each message (`messageActions`, asked as the clock moves, and Eltanin's `canReport`), the
 * composer's reply and edit modes, and the "Who reacted" and report dialogs. A reply or an edit
 * of a message that's been deleted meanwhile stops by itself; a reply says so ("The message you
 * were replying to was deleted.") and keeps its text.
 */
export function useThreadActions({
  conversation,
  content,
  reader,
  loadOlder
}: {
  conversation: Conversation;
  content: ThreadContent;
  reader: Pick<UserSummary, 'id'>;
  /**
   * Loads the next page of older messages (the thread's query's `fetchNextPage`), rejecting when
   * it fails.
   */
  loadOlder: () => Promise<unknown>;
}): ThreadActions {
  const queryClient = useQueryClient();
  const {id} = conversation;
  const [replyToId, setReplyToId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{messageId: string; isSaving: boolean} | null>(null);
  const [isEditChanged, setEditChanged] = useState(false);
  const [whoReacted, setWhoReacted] = useState<string | null>(null);
  const [reporting, setReporting] = useState<{messageId: string; opening: number} | null>(null);
  const openings = useRef(0);
  // The search for a quoted message under way: a new one, or the conversation going, stops it.
  const finding = useRef<AbortController | null>(null);
  useEffect(() => () => finding.current?.abort(), []);

  const live = (messageId: string | null | undefined) => {
    const message = messageId ? content.sources.get(messageId) : undefined;
    return message && message.deletedAt === null ? message : undefined;
  };
  const replySource = live(replyToId);
  const editSource = live(editing?.messageId);

  // The message being answered was deleted (by its author elsewhere, or a moderator): the reply
  // stops, what was written stays in the field, and screen readers hear why the bar went.
  const isReplyGone = replyToId !== null && replySource === undefined;
  useEffect(() => {
    if (!isReplyGone) return;
    setReplyToId(null);
    announce('The message you were replying to was deleted.');
  }, [isReplyGone]);

  function actionsOf(message: ConversationMessage): ChatMessageActions {
    return {
      ...messageActions(message, conversation, reader.id, Date.now()),
      canReport: canReport(
        {
          authorId: message.author.id,
          deletedAt: message.deletedAt,
          removedByModerator: message.removedByModerator
        },
        reader.id
      )
    };
  }

  function startEdit(messageId: string) {
    setReplyToId(null);
    setEditing({messageId, isSaving: false});
  }

  async function saveEdit(text: string) {
    if (!editSource || editing?.isSaving) return;
    const messageId = editSource.id;
    // The same text again changes nothing: no request, no "Edited".
    if (text === editSource.body.trim()) {
      setEditing(null);
      return;
    }
    setEditing({messageId, isSaving: true});
    const saved = await editMessage(queryClient, id, messageId, text);
    setEditing(current =>
      current?.messageId !== messageId ? current : saved ? null : {messageId, isSaving: false}
    );
  }

  async function copyText(text: string) {
    try {
      if (!navigator.clipboard) throw new Error('No clipboard access');
      await navigator.clipboard.writeText(text);
      toast('positive', 'Text copied');
    } catch {
      toast('negative', 'The text couldn’t be copied. Select it and copy it instead.');
    }
  }

  /** Whether the conversation has older messages to load. */
  const hasOlder = () =>
    Boolean(queryClient.getQueryData<MessagesData>(chatKeys.messages(id))?.pages.at(-1)?.olderCursor);

  const whoReactedTo = live(whoReacted);
  const closeReport = () => setReporting(null);

  return {
    thread: {
      actionsFor: (message: ChatMessage) => {
        const source = content.sources.get(message.id);
        return source ? actionsOf(source) : NO_ACTIONS;
      },
      onReply: messageId => {
        setEditing(null);
        setReplyToId(messageId);
      },
      onReact: (messageId, type) => reactToMessage(queryClient, id, messageId, type),
      onEdit: startEdit,
      onDelete: messageId => {
        // The reader's own doing, announced as such: the reply to it just stops.
        if (messageId === replyToId) setReplyToId(null);
        void deleteMessage(queryClient, id, messageId);
      },
      onCopyText: text => void copyText(text),
      onShowReactions: setWhoReacted,
      onReport: messageId => {
        openings.current += 1;
        setReporting({messageId, opening: openings.current});
      },
      onFindMessage: messageId => {
        finding.current?.abort();
        const search = new AbortController();
        finding.current = search;
        return findMessage(queryClient, id, messageId, {loadOlder, hasOlder, signal: search.signal});
      }
    },
    composer: {
      replyingTo: replySource
        ? {
            messageId: replySource.id,
            authorName: replySource.author.displayName,
            isOwn: replySource.author.id === reader.id,
            text: spokenContent({
              text: excerptOf(replySource) ?? '',
              attachmentSummary:
                attachmentSummary(
                  replySource.attachments.length,
                  replySource.attachments.map(attachment => attachment.kind)
                ) ?? undefined
            })
          }
        : null,
      onCancelReply: () => setReplyToId(null),
      editing: editSource
        ? {
            key: editSource.id,
            text: editSource.body,
            allowsEmpty: editSource.attachments.length > 0,
            isSaving: editing?.isSaving ?? false
          }
        : null,
      onSaveEdit: text => void saveEdit(text),
      onCancelEdit: () => setEditing(null),
      onEditChanged: setEditChanged,
      onEditLast: () => {
        const last = content.messages.findLast(message => {
          const source = content.sources.get(message.id);
          return source && message.isOwn && actionsOf(source).canEdit;
        });
        if (last) startEdit(last.id);
      }
    },
    // Once saving, the edit goes on its own: leaving no longer loses it.
    hasUnsavedEdit: editSource !== undefined && isEditChanged && !(editing?.isSaving ?? false),
    replyTo: replySource ? quoteOf(replySource) : null,
    replySent: () => setReplyToId(null),
    dialogs: (
      <>
        <DialogContainer onDismiss={() => setWhoReacted(null)}>
          {whoReactedTo && (
            <WhoReactedDialog
              summary={whoReactedTo.reactions}
              reactors={{
                queryKey: [...chatKeys.all, 'reactors', id, whoReactedTo.id],
                fetchPage: (type, cursor, signal) =>
                  chatApi.reactors(id, whoReactedTo.id, {type, cursor}, signal)
              }}
            />
          )}
        </DialogContainer>
        <DialogContainer onDismiss={closeReport}>
          {reporting && (
            <ReportDialog
              key={reporting.opening}
              target={{kind: 'message', conversationId: id, id: reporting.messageId}}
              contentLabel="message"
              onClose={closeReport}
            />
          )}
        </DialogContainer>
      </>
    )
  };
}
