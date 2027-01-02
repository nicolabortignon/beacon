// Chat building blocks for the web (Atria): the conversation list, the thread, the composer, and
// the pure decisions behind them, which the native blocks share in behaviour.

export {
  ChatComposer,
  type ChatComposerEdit,
  type ChatComposerProps,
  type ChatComposerReply
} from './ChatComposer';
export {CHAT_MEDIA_WIDTH, ChatThread, type ChatThreadProps} from './ChatThread';
export {
  ConversationAvatar,
  type ConversationAvatarProps,
  type ConversationItem,
  ConversationList,
  ConversationListItem,
  type ConversationListItemProps,
  type ConversationListProps
} from './ConversationList';
export * from './chatModel';
