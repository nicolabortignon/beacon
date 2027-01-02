import type {ReactionType} from '@beacon/core';
import {
  ActionButton,
  AlertDialog,
  Button,
  DialogContainer,
  ProgressCircle,
  Text
} from '@react-spectrum/s2';
import ChevronDownIcon from '@react-spectrum/s2/icons/ChevronDown';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {measure} from '../layout' with {type: 'macro'};
import {metaFont} from '../meta' with {type: 'macro'};
import {
  Fragment,
  type KeyboardEvent,
  memo,
  type MouseEvent,
  type ReactNode,
  type UIEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import {Heading, VisuallyHidden} from 'react-aria-components';
import {announce} from '../announce';
import {
  announcementFor,
  type ChatMessage,
  type ChatMessageActions,
  type ChatMessageGroup,
  type ChatReceipt,
  dayLabel,
  EDITED_TEXT,
  firstUnreadMessageId,
  formatMessageTime,
  isNearBottom,
  keepPlaceScrollTop,
  lastOwnMessageId,
  messagesChange,
  openingScrollTop,
  receiptFor,
  type ScrollMetrics,
  scrollDecision,
  shouldLoadOlder,
  threadDays,
  tombstoneText,
  typingText
} from './chatModel';
import {
  MessageActionsMenu,
  type MessageMenuHandlers,
  MessageQuote,
  menuKeys,
  ReactionChips
} from './MessageParts';
import {PersonAvatar} from '../PersonAvatar';
import {useNow} from '../useNow';

export interface ChatThreadProps {
  /** The conversation's messages, oldest first. */
  messages: readonly ChatMessage[];
  /** Names the scrollable message area, e.g. "Messages in Design team". */
  'aria-label': string;
  /**
   * Who is typing now, in the order they started: shown under the last message, in a polite
   * status line screen readers hear when it changes (the same names again say nothing).
   */
  typingNames?: readonly string[];
  /** "Try again" on a message that wasn't sent. */
  onRetry?: (messageId: string) => void;
  /**
   * "Discard" on a message that wasn't sent, to take it out for good (one the server refused
   * would be refused again). Focus goes to the thread, as the message goes.
   */
  onDiscard?: (messageId: string) => void;
  /** Called near the top, for older messages. Leave it out when there are none. */
  onLoadOlder?: () => void;
  /** Older messages are on their way: progress shows at the top. */
  isLoadingOlder?: boolean;
  /**
   * A message's body, e.g. its Beacon Markdown. By default, its plain text with line breaks kept.
   * Never raw HTML. Not asked for a deleted message, which shows its tombstone instead.
   */
  renderBody?: (message: ChatMessage) => ReactNode;
  /**
   * A message's images and files (Atria gives posts' image grid, with its viewer, and file rows),
   * shown in its bubble above its text, at most `CHAT_MEDIA_WIDTH` wide. Asked only for a message
   * that has some (`attachmentSummary`) and isn't deleted; a message with no text shows them
   * alone.
   */
  renderAttachments?: (message: ChatMessage) => ReactNode;
  /**
   * The reader's last read message as it was when the conversation opened: an "Unread messages"
   * line goes before the first message from someone else after it, and the thread opens there.
   * Keep passing that same id while marking messages read, so the line stays put.
   */
  lastReadMessageId?: string;
  /** The level of the day separators' and the unread line's headings. */
  headingLevel?: 2 | 3 | 4 | 5 | 6;
  /** The time day labels count from; by default the clock, updated every minute. */
  now?: number;
  /**
   * What the reader may do with a message (Atria: `@beacon/core`'s `messageActions`, asked again
   * as the clock moves, and Eltanin's `canReport`). Its menu offers those it has callbacks for;
   * without this, only "Copy text" and "Who reacted". Never asked for a deleted message.
   */
  actionsFor?: (message: ChatMessage) => ChatMessageActions;
  /** "Reply": the composer answers the message. */
  onReply?: (messageId: string) => void;
  /** The reader's reaction from a chip, the picker or the menu: null takes it back. */
  onReact?: (messageId: string, type: ReactionType | null) => void;
  /** "Edit": the composer edits the message. */
  onEdit?: (messageId: string) => void;
  /** Deletes the message, once the reader has confirmed in the thread's "Delete message?". */
  onDelete?: (messageId: string) => void;
  /** "Copy text", with the message's plain text. */
  onCopyText?: (text: string) => void;
  /** "Who reacted". */
  onShowReactions?: (messageId: string) => void;
  /** "Report…" (Eltanin), for the messages `actionsFor` says `canReport`. Left out: no item. */
  onReport?: (messageId: string) => void;
  /**
   * Loads older messages until the one a quote names is in the thread, saying whether it found
   * it; the thread then goes to it. Left out: a quote of a message that isn't loaded goes nowhere.
   */
  onFindMessage?: (messageId: string) => Promise<boolean>;
  /**
   * The id of the message field after the thread: a "Skip to message box" link, shown while it has
   * focus, starts the thread and takes focus there past every message's buttons. Left out (say,
   * while the field is disabled): no link.
   */
  composerId?: string;
  /**
   * A line above the oldest message, once it's loaded (no `onLoadOlder`): where the reader's
   * history starts, as `@beacon/core`'s `threadStartNote` says it.
   */
  startNote?: string;
}

// Fills the height its parent gives it. Progress loading older messages floats over its top, and
// the "New messages" button over its foot.
const frame = style({
  position: 'relative',
  display: 'flex',
  flexDirection: 'column',
  height: 'full',
  minHeight: 0
});

// The focus ring is drawn inside, where the scroll area can't clip it. Positioned, so it's the
// containing block of each message's VisuallyHidden words (absolutely positioned at their place in
// the thread) and scrolls them with it; unpositioned, they escaped to the frame and a long thread
// stretched the window's scroll far below the app frame.
const scrollArea = style({
  position: 'relative',
  flexGrow: 1,
  minHeight: 0,
  overflowY: 'auto',
  overscrollBehaviorY: 'contain',
  outlineStyle: {default: 'none', ':focus-visible': 'solid'},
  outlineWidth: 2,
  outlineOffset: -2,
  outlineColor: 'focus-ring'
});

const content = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
  padding: 16
});

// Floats over the top of the thread rather than pushing its messages down as it comes and goes.
const olderProgress = style({
  position: 'absolute',
  top: 8,
  insetX: 0,
  zIndex: 1,
  display: 'flex',
  justifyContent: 'center',
  pointerEvents: 'none'
});

const day = style({display: 'flex', flexDirection: 'column', gap: 12});

// Metadata: Geist Mono at a fixed 12px.
const separator = style({
  margin: 0,
  textAlign: 'center',
  ...metaFont(),
  fontWeight: 'normal',
  color: 'neutral-subdued'
});

// The unread line: its words between two rules, neutral (accent is for the one primary action,
// Send; the playbook's A19). Metadata, so Geist Mono at a fixed 12px in neutral-subdued; the rules
// are S2's medium Divider (2px, gray-200). Not S2's Divider itself: it draws an <hr>, which can't
// go inside the heading that lets screen readers jump to the line.
const unreadLine = style({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  margin: 0,
  ...metaFont(),
  fontWeight: 'normal',
  color: {default: 'neutral-subdued', forcedColors: 'ButtonText'}
});

const unreadRule = style({
  flexGrow: 1,
  height: '[2px]',
  borderRadius: 'full',
  backgroundColor: {default: 'gray-200', forcedColors: 'ButtonBorder'}
});

/** A day's groups, split where the unread line goes: it comes before the second part. */
function splitAtUnread(groups: readonly ChatMessageGroup[]): ChatMessageGroup[][] {
  const at = groups.findIndex(group => group.startsUnread);
  return at <= 0 ? [[...groups]] : [groups.slice(0, at), groups.slice(at)];
}

// Bubbles in a group stack tightly; groups are set further apart.
const list = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  margin: 0,
  padding: 0,
  listStyleType: 'none'
});

// A message can take focus (going to a quoted message, or after one is deleted), so it has the
// thread's focus ring. Its actions button shows while the pointer is on the message or focus is in
// it, and always on touch screens (`--beacon-chat-actions`, read by `actionsSlot`).
const item = style<{isOwn: boolean; isGroupStart: boolean; isFirstInDay: boolean}>({
  display: 'flex',
  flexDirection: 'column',
  alignItems: {default: 'start', isOwn: 'end'},
  minWidth: 0,
  // Others' follow-on bubbles line up with the first, past the initials.
  paddingStart: {default: 40, isOwn: 0, isGroupStart: 0},
  marginTop: {default: 0, isGroupStart: {default: 12, isFirstInDay: 0}},
  borderRadius: 'lg',
  outlineStyle: {default: 'none', ':focus-visible': 'solid'},
  outlineWidth: 2,
  outlineOffset: 2,
  outlineColor: 'focus-ring',
  '--beacon-chat-actions': {
    type: 'opacity',
    value: {default: 0, ':hover': 1, ':focus-within': 1, touch: 1}
  }
});

// The bubble and its actions button beside it (before it, for the reader's own), as wide as the
// message, so the bubble's share of it is counted from the thread's width.
const bubbleRow = style<{isOwn: boolean}>({
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  width: 'full',
  minWidth: 0,
  flexDirection: {default: 'row', isOwn: 'row-reverse'}
});

const actionsSlot = style<{isOpen: boolean}>({
  flexShrink: 0,
  opacity: {default: '--beacon-chat-actions', isOpen: 1}
});

// Someone else's first message: initials beside the name, time and bubble.
const groupStart = style({display: 'flex', gap: 8, width: 'full', minWidth: 0});

const groupColumn = style({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'start',
  gap: 4,
  flexGrow: 1,
  minWidth: 0
});

const header = style({
  display: 'flex',
  alignItems: 'baseline',
  flexWrap: 'wrap',
  columnGap: 8,
  marginBottom: 2
});

const name = style({font: 'ui', fontWeight: 'bold', color: 'neutral', overflowWrap: 'anywhere'});

const metadata = style({
  ...metaFont(),
  color: 'neutral-subdued'
});

// Others' on grey, the reader's on a subtle informative blue: both with neutral text at over
// 10:1, light or dark. Not the accent, which the Send button has to itself. In forced colours,
// where backgrounds go, a border keeps each bubble's shape. A deleted message keeps the bubble's
// shape as a quiet dashed gray-400 outline with no fill, so it reads as something that was there.
// At most 85% of the thread, and the readable measure on a wide one.
const bubble = style<{isOwn: boolean; isRemoved: boolean}>({
  ...measure('85%'),
  minWidth: 0,
  boxSizing: 'border-box',
  paddingX: 12,
  paddingY: 8,
  borderRadius: 'lg',
  borderStyle: {default: 'solid', isRemoved: 'dashed'},
  borderWidth: 1,
  borderColor: {default: 'transparent', isRemoved: 'gray-400', forcedColors: 'ButtonBorder'},
  backgroundColor: {default: 'gray-100', isOwn: 'informative-subtle', isRemoved: 'transparent'},
  font: 'body',
  color: 'neutral',
  overflowWrap: 'anywhere'
});

const plainText = style({whiteSpace: 'pre-wrap'});

/** The widest a message's images and files show, in pixels: a bubble's, well short of a post's. */
export const CHAT_MEDIA_WIDTH = 320;

// A message's images and files, above its text: as wide as CHAT_MEDIA_WIDTH where the bubble has
// room (the bubble fits itself to them), narrower where it hasn't. (The macro takes the number
// itself, not the constant.)
const media = style<{isAboveText: boolean}>({
  width: 320,
  maxWidth: 'full',
  marginBottom: {default: 0, isAboveText: 8}
});

// What a deleted message says in its place: metadata, so Geist Mono at a fixed 12px, upright, in
// neutral-subdued.
const tombstoneLine = style({
  display: 'block',
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: 'neutral-subdued'
});

// "Edited", at the end of the bubble: metadata, so Geist Mono at a fixed 12px.
const editedMark = style({
  display: 'block',
  marginTop: 2,
  ...metaFont(),
  color: 'neutral-subdued',
  textAlign: 'end'
});

const receiptLine = style({display: 'flex', alignItems: 'center', gap: 4, marginTop: 2});

const receiptText = style<{isFailed: boolean}>({
  ...metaFont(),
  color: {default: 'neutral-subdued', isFailed: 'negative'}
});

// Who is typing: metadata, so Geist Mono at a fixed 12px. Always there and a line tall, empty
// while nobody types, so someone starting doesn't move the thread (and screen readers, which
// only hear changes to a live region already on the page, hear it).
const typing = style({
  margin: 0,
  minHeight: '[16px]',
  ...metaFont(),
  color: 'neutral-subdued'
});

// The thread's first line: metadata, so Geist Mono at a fixed 12px, subdued and centred.
const startLine = style({
  display: 'block',
  textAlign: 'center',
  ...metaFont(),
  color: 'neutral-subdued'
});

const jumpPlacement = style({
  position: 'absolute',
  bottom: 16,
  insetX: 0,
  display: 'flex',
  justifyContent: 'center',
  pointerEvents: 'none'
});

const jumpButton = style({pointerEvents: 'auto', borderRadius: 'full', boxShadow: 'elevated'});

// "Skip to message box": the pill of the app's "Skip to content" (AppShell), over the top of the
// thread. The thread sits mid-page, so the link is hidden by opacity until it has focus, not moved
// off the top, where it would cover the header.
const skipLink = style({
  position: 'absolute',
  top: 8,
  insetStart: 8,
  zIndex: 2,
  paddingX: 16,
  paddingY: 8,
  borderRadius: 'full',
  backgroundColor: 'neutral',
  font: 'ui',
  // After `font`, which sets a colour of its own.
  color: 'gray-25',
  fontWeight: 'bold',
  textDecoration: 'none',
  opacity: {default: 0, ':focus': 1},
  pointerEvents: {default: 'none', ':focus': 'auto'}
});

function metricsOf(element: HTMLElement): ScrollMetrics {
  const {scrollTop, scrollHeight, clientHeight} = element;
  return {scrollTop, scrollHeight, clientHeight};
}

/*
 * The chat thread.
 * - S2 gap (S2 1.9.0): S2 has no chat message list. `ListView` is a grid of single-line rows,
 *   virtualised in a box of fixed height, with no bubbles, no grouping by author and day, and no
 *   "stay at the latest message" scrolling; the playbook counts chat bubbles among the patterns
 *   S2 doesn't have (§5.1).
 * - Composes: S2 `Button` ("New messages"), `ActionButton`s ("Try again", "Discard"),
 *   `ProgressCircle` and `Text`; React Aria `Heading` (day separators and the unread line, so
 *   screen readers can jump to them) and `VisuallyHidden`; Beacon's `PersonAvatar` (photo or
 *   initials); an ordered list per day; a message's images and files from `renderAttachments`
 *   (posts' image grid, viewer and file rows, in Atria), up to 320px wide in the bubble, above its
 *   text; Bellatrix's parts (MessageParts.tsx): the reply quote, the reaction chips (S2
 *   `ToggleButtonGroup`) and the actions menu (S2 `ActionMenu`); S2 `AlertDialog` in a
 *   `DialogContainer` for "Delete message?"; a "Skip to message box" link in the app's skip-link
 *   pill.
 * - Tokens: bubbles `gray-100` (others) and `informative-subtle` (the reader's), neutral text,
 *   `lg` radius, a `ButtonBorder` outline in forced colours; a deleted message's bubble a dashed
 *   1px `gray-400` outline with no fill; names in `ui` bold; times, day separators, receipts, the
 *   unread line, the first line (`startNote`), the typing line and a deleted message's words in
 *   Geist Mono 12/16, `neutral-subdued` (negative for "Not sent"); the unread line's rules in S2's
 *   medium Divider tokens.
 * - Behaviour: a labelled region that keyboard users can focus and scroll; each message is a list
 *   item that reads "Ada Lovelace, 14:05: Lunch?" (", edited" after the time once edited, then its
 *   quote, its text and its reaction chips); a deleted one keeps its place, group and time and
 *   reads "Ada Lovelace, 14:05: Removed by a moderator" (or "This message was deleted", "You
 *   deleted this message", when its author deleted it), with no receipt, quote, chips or actions;
 *   the first line is text before the lists, read before the first message and never one of
 *   them; others' new messages are announced through the shared announcer, once; "New messages"
 *   and "Discard" take focus back to the region. Each message's actions button is in the tab order
 *   (shown while the pointer is on the message or focus is in it, and always on touch screens),
 *   and Shift+F10 or the context menu key opens it from anywhere in the message (the browser's
 *   own menu, which the key also asks for, kept away while it's open). A quote goes to
 *   the message it quotes (loading older ones through `onFindMessage`), which takes focus;
 *   confirming a deletion moves focus to the next message. The typing line (S2 has no typing
 *   indicator; text, never animated dots) is a `role="status"` line after the last message,
 *   always there and a line tall, so it never moves the thread, and screen readers hear
 *   "Ada Lovelace is typing…" politely when who is typing changes, not on every signal.
 * - Gap: each message is its own set of tab stops (its menu button, its chips), where the plan
 *   wants the thread to be one tab stop with arrow keys between messages. Until then, a "Skip to
 *   message box" link starts the thread (shown while it has focus, as the app's "Skip to content"
 *   is) and takes focus to the composer's field (`composerId`). Follow-up: Bellatrix's one-tab-stop
 *   thread, the React Aria `GridList` pattern (recorded in the plan's Accessibility).
 * - Exit: an S2 chat or message-list component.
 */

/**
 * A conversation's messages: day separators (headings), messages grouped by author with the
 * author's initials, name and time once per group, the receipt under the reader's last message,
 * and who is typing. Plain props: the thread knows nothing of the API.
 *
 * It scrolls itself, filling the height its parent gives it. It starts at the latest message, or at
 * the "Unread messages" line (see `lastReadMessageId`), and stays at the latest as messages arrive
 * while the reader is there; a reader who scrolled up gets a "New
 * messages" button instead. Near the top it calls `onLoadOlder`, and keeps the reader's place
 * when older messages arrive. Messages from others are announced to screen readers through the
 * shared announcer; the typing line is a polite status line of its own, heard as who is typing
 * changes. Give it a `key` per conversation.
 */
export function ChatThread({
  messages,
  'aria-label': label,
  typingNames = [],
  onRetry,
  onDiscard,
  onLoadOlder,
  isLoadingOlder = false,
  renderBody,
  renderAttachments,
  lastReadMessageId,
  headingLevel = 2,
  now,
  actionsFor,
  onReply,
  onReact,
  onEdit,
  onDelete,
  onCopyText,
  onShowReactions,
  onReport,
  onFindMessage,
  composerId,
  startNote
}: ChatThreadProps) {
  const clock = useNow();
  const today = now ?? clock;
  const firstUnreadId = useMemo(
    () => firstUnreadMessageId(messages, lastReadMessageId),
    [messages, lastReadMessageId]
  );
  const days = useMemo(() => threadDays(messages, firstUnreadId), [messages, firstUnreadId]);
  const lastOwnId = useMemo(() => lastOwnMessageId(messages), [messages]);
  const typingLine = typingText(typingNames);

  const scroller = useRef<HTMLElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const unreadHeading = useRef<HTMLHeadingElement>(null);
  // The messages as last rendered, null before the first render.
  const previous = useRef<readonly ChatMessage[] | null>(null);
  // Whether it has opened: drawn with messages for the first time. A thread mounted empty while
  // its first page loads opens when the page arrives.
  const opened = useRef(false);
  // Whether the reader is at the latest message, as of their last scroll.
  const atBottom = useRef(true);
  // Where the scroll area was after the last render, scroll or resize.
  const lastMetrics = useRef<ScrollMetrics | null>(null);
  // Asked for older messages, and not yet left the top or had them.
  const olderRequested = useRef(false);
  const [newMessagesBelow, setNewMessagesBelow] = useState(false);
  // Each message's element id: the thread's own prefix, then the message's id.
  const threadId = useId();
  const elementIdOf = (messageId: string) => `${threadId}-message-${messageId}`;
  // A quoted message being loaded, to go to once it's drawn.
  const pendingJump = useRef<string | null>(null);
  // The message whose deletion is being confirmed.
  const [deleting, setDeleting] = useState<string | null>(null);

  /** Brings a message into view and puts focus on it; false when it isn't drawn. */
  function goTo(messageId: string): boolean {
    const element = document.getElementById(elementIdOf(messageId));
    if (!element) return false;
    element.scrollIntoView?.({block: 'center'});
    element.focus({preventScroll: true});
    return true;
  }

  // The messages' buttons and menus call the handlers given last, through functions that stay the
  // same: each message is drawn again only when it changes, not whenever the page around the
  // thread does (as a file uploads), even if that passes new handlers each time.
  const latest = useRef({
    onRetry,
    onDiscard,
    onReply,
    onReact,
    onEdit,
    onCopyText,
    onShowReactions,
    onReport,
    onFindMessage
  });
  useLayoutEffect(() => {
    latest.current = {
      onRetry,
      onDiscard,
      onReply,
      onReact,
      onEdit,
      onCopyText,
      onShowReactions,
      onReport,
      onFindMessage
    };
  });
  const retry = useCallback((messageId: string) => latest.current.onRetry?.(messageId), []);
  const discard = useCallback((messageId: string) => {
    latest.current.onDiscard?.(messageId);
    // The message and its button go: focus stays in the thread, where the reader was.
    scroller.current?.focus({preventScroll: true});
  }, []);

  const openQuote = useCallback((messageId: string) => {
    const find = latest.current.onFindMessage;
    if (goTo(messageId) || !find) return;
    pendingJump.current = messageId;
    void find(messageId).then(found => {
      if (pendingJump.current !== messageId) return;
      if (!found || goTo(messageId)) pendingJump.current = null;
    });
    // goTo reads only the thread's own id, which stays the same.
  }, []);

  function confirmDelete(messageId: string) {
    const at = messages.findIndex(message => message.id === messageId);
    const next = messages.slice(at + 1).find(message => !tombstoneText(message));
    onDelete?.(messageId);
    // Focus goes to the next message (or the thread) once the dialog has gone: the menu button it
    // would go back to goes with the message's actions.
    setTimeout(() => {
      const target = next ? document.getElementById(elementIdOf(next.id)) : scroller.current;
      target?.focus({preventScroll: true});
    }, 0);
  }

  // Which items a menu offers follows which handlers there are; the handlers themselves can change
  // every render without drawing the messages again.
  const [hasReply, hasReact, hasEdit, hasDelete, hasCopy, hasReactions, hasReport] = [
    onReply,
    onReact,
    onEdit,
    onDelete,
    onCopyText,
    onShowReactions,
    onReport
  ].map(Boolean);
  const handlers = useMemo<MessageMenuHandlers>(
    () => ({
      onReply: hasReply ? messageId => latest.current.onReply?.(messageId) : undefined,
      onReact: hasReact ? (messageId, type) => latest.current.onReact?.(messageId, type) : undefined,
      onEdit: hasEdit ? messageId => latest.current.onEdit?.(messageId) : undefined,
      onAskDelete: hasDelete ? setDeleting : undefined,
      onCopyText: hasCopy ? text => latest.current.onCopyText?.(text) : undefined,
      onShowReactions: hasReactions
        ? messageId => latest.current.onShowReactions?.(messageId)
        : undefined,
      onReport: hasReport ? messageId => latest.current.onReport?.(messageId) : undefined
    }),
    [hasReply, hasReact, hasEdit, hasDelete, hasCopy, hasReactions, hasReport]
  );

  function requestOlder(metrics: ScrollMetrics) {
    if (!shouldLoadOlder(metrics)) {
      olderRequested.current = false;
      return;
    }
    if (!onLoadOlder || isLoadingOlder || olderRequested.current) return;
    olderRequested.current = true;
    onLoadOlder();
  }

  function scrollToBottom(element: HTMLElement) {
    element.scrollTop = element.scrollHeight;
    atBottom.current = true;
    setNewMessagesBelow(false);
  }

  // Before paint, so the reader never sees the thread in the wrong place.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const before = previous.current;
    previous.current = messages;
    const isOpening = !opened.current && messages.length > 0;
    if (isOpening) opened.current = true;
    // Opening is a load, not news: nothing to announce, and it goes where opening goes.
    const change = before === null || isOpening ? null : messagesChange(before, messages);
    const decision = scrollDecision(change, atBottom.current);
    const line = unreadHeading.current;
    if (isOpening && line) {
      // Opening at what the reader hasn't read.
      const lineTop =
        line.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop;
      element.scrollTop = openingScrollTop(lineTop, element);
      atBottom.current = isNearBottom(metricsOf(element));
    } else if (decision.scroll === 'to-bottom') scrollToBottom(element);
    else if (decision.scroll === 'keep-place' && lastMetrics.current) {
      element.scrollTop = keepPlaceScrollTop(lastMetrics.current, element.scrollHeight);
    }
    if (decision.newMessagesBelow) setNewMessagesBelow(true);
    if (change?.prepended || change?.replaced) olderRequested.current = false;
    lastMetrics.current = metricsOf(element);
    requestOlder(lastMetrics.current);

    const announcement = change && announcementFor(change);
    if (announcement) announce(announcement);
    // A quoted message that was being loaded is here now.
    if (pendingJump.current && goTo(pendingJump.current)) pendingJump.current = null;
    // Only a change of messages moves the thread; the rest reads this render's props.
  }, [messages]);

  // Whatever else changes height (the typing line, a receipt, an image in a body, the window or
  // the composer beside it) keeps a reader at the bottom there.
  useEffect(() => {
    const element = scroller.current;
    const contents = inner.current;
    if (!element || !contents) return;
    const observer = new ResizeObserver(() => {
      if (atBottom.current) element.scrollTop = element.scrollHeight;
      lastMetrics.current = metricsOf(element);
    });
    observer.observe(element);
    observer.observe(contents);
    return () => observer.disconnect();
  }, []);

  function onScroll(event: UIEvent<HTMLElement>) {
    const metrics = metricsOf(event.currentTarget);
    lastMetrics.current = metrics;
    atBottom.current = isNearBottom(metrics);
    if (atBottom.current) setNewMessagesBelow(false);
    requestOlder(metrics);
  }

  function showLatest() {
    const element = scroller.current;
    if (!element) return;
    scrollToBottom(element);
    // The button goes: focus moves to the messages, where the reader was headed.
    element.focus({preventScroll: true});
  }

  return (
    <div className={frame}>
      {composerId && (
        // Past every message's buttons to the field. Focused by hand: a fragment link only moves
        // where the next Tab starts in some browsers.
        <a
          href={`#${composerId}`}
          className={skipLink}
          onClick={event => {
            event.preventDefault();
            document.getElementById(composerId)?.focus();
          }}>
          Skip to message box
        </a>
      )}
      {isLoadingOlder && (
        <div className={olderProgress}>
          <ProgressCircle size="S" isIndeterminate aria-label="Loading older messages" />
        </div>
      )}
      <section
        ref={scroller}
        aria-label={label}
        // Keyboard users can scroll it.
        tabIndex={0}
        onScroll={onScroll}
        className={scrollArea}>
        <div ref={inner} className={content}>
          {startNote && !onLoadOlder && <Text styles={startLine}>{startNote}</Text>}
          {days.map(chatDay => (
            <div key={chatDay.key} className={day}>
              <Heading level={headingLevel} className={separator}>
                {dayLabel(chatDay.sentAt, today)}
              </Heading>
              {splitAtUnread(chatDay.groups).map(part => (
                <Fragment key={part[0]?.key}>
                  {part[0]?.startsUnread && (
                    <Heading level={headingLevel} ref={unreadHeading} className={unreadLine}>
                      <span aria-hidden className={unreadRule} />
                      Unread messages
                      <span aria-hidden className={unreadRule} />
                    </Heading>
                  )}
                  <ol className={list}>
                    {part.flatMap((group, groupIndex) =>
                      group.messages.map((message, index) => (
                        <MessageItem
                          key={message.id}
                          elementId={elementIdOf(message.id)}
                          message={message}
                          isGroupStart={index === 0}
                          isFirstInDay={groupIndex === 0 && index === 0}
                          receipt={receiptFor(message, lastOwnId)}
                          onRetry={onRetry && retry}
                          onDiscard={onDiscard && discard}
                          renderBody={renderBody}
                          renderAttachments={renderAttachments}
                          actions={
                            actionsFor && !tombstoneText(message) ? actionsFor(message) : null
                          }
                          handlers={handlers}
                          onOpenQuote={openQuote}
                        />
                      ))
                    )}
                  </ol>
                </Fragment>
              ))}
            </div>
          ))}
          <p role="status" className={typing}>
            {typingLine}
          </p>
        </div>
      </section>
      <DialogContainer onDismiss={() => setDeleting(null)}>
        {deleting !== null && (
          <AlertDialog
            title="Delete message?"
            variant="destructive"
            primaryActionLabel="Delete"
            cancelLabel="Cancel"
            onPrimaryAction={() => confirmDelete(deleting)}>
            Everyone in this conversation will see that a message was deleted.
          </AlertDialog>
        )}
      </DialogContainer>
      {newMessagesBelow && (
        <div className={jumpPlacement}>
          <div className={jumpButton}>
            <Button variant="primary" onPress={showLatest}>
              <ChevronDownIcon />
              <Text>New messages</Text>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

interface MessageItemProps {
  elementId: string;
  message: ChatMessage;
  isGroupStart: boolean;
  isFirstInDay: boolean;
  receipt: ChatReceipt | null;
  onRetry?: (messageId: string) => void;
  onDiscard?: (messageId: string) => void;
  renderBody?: (message: ChatMessage) => ReactNode;
  renderAttachments?: (message: ChatMessage) => ReactNode;
  /** What the reader may do with it; null for a deleted message or without `actionsFor`. */
  actions: ChatMessageActions | null;
  handlers: MessageMenuHandlers;
  onOpenQuote: (messageId: string) => void;
}

/**
 * One message, as a list item that reads "Ada Lovelace, 14:05: Lunch?" (or "You, …", with
 * ", Not sent" when it failed). The visible group header repeats that, so it's hidden from
 * screen readers. Its images and files come first in the bubble, then its text, if it has any. A
 * deleted message shows what its tombstone says in place of both. Drawn again only when its props
 * change.
 */
const MessageItem = memo(function MessageItem({
  elementId,
  message,
  isGroupStart,
  isFirstInDay,
  receipt,
  onRetry,
  onDiscard,
  renderBody,
  renderAttachments,
  actions,
  handlers,
  onOpenQuote
}: MessageItemProps) {
  const bubbleId = useId();
  const [isMenuOpen, setMenuOpen] = useState(false);
  const {isOwn} = message;
  const time = formatMessageTime(message.sentAt);
  const tombstone = tombstoneText(message);
  const keys = tombstone === null ? menuKeys(message, actions, handlers) : [];

  // Shift+F10 and the context menu key open the message's menu from anywhere in it. Browsers
  // follow either with a `contextmenu` event (some on the key's release, once focus is in the
  // menu, whose events reach here through its portal), which would open their own menu over it:
  // while the menu the key opened is open, that's cancelled. A right click is left alone.
  const isKeyMenu = useRef(false);
  function onKeyDown(event: KeyboardEvent<HTMLLIElement>) {
    const isMenuKey = event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
    if (!isMenuKey || keys.length === 0) return;
    event.preventDefault();
    isKeyMenu.current = true;
    setMenuOpen(true);
  }
  function onContextMenu(event: MouseEvent<HTMLLIElement>) {
    if (isKeyMenu.current) event.preventDefault();
  }
  function openMenu(isOpen: boolean) {
    if (!isOpen) isKeyMenu.current = false;
    setMenuOpen(isOpen);
  }
  const showsMedia =
    tombstone === null &&
    (message.attachmentSummary ?? '') !== '' &&
    renderAttachments !== undefined;
  // A message of only images and files has no text to show: no empty line under them.
  const showsText = message.text !== '' || !showsMedia;

  const visibleHeader = isGroupStart && (
    <div aria-hidden="true" className={header}>
      {!isOwn && <span className={name}>{message.authorName}</span>}
      <time dateTime={message.sentAt} className={metadata}>
        {time}
      </time>
    </div>
  );

  const isEdited = tombstone === null && Boolean(message.editedAt);
  const bubbleBox = (
    <div id={bubbleId} className={bubble({isOwn, isRemoved: tombstone !== null})}>
      <VisuallyHidden elementType="span">
        {`${isOwn ? 'You' : message.authorName}, `}
        <time dateTime={message.sentAt}>{time}</time>
        {isEdited ? ', edited: ' : ': '}
      </VisuallyHidden>
      {tombstone !== null ? (
        <span className={tombstoneLine}>{tombstone}</span>
      ) : (
        <>
          {message.quote && <MessageQuote quote={message.quote} onPress={onOpenQuote} />}
          {showsMedia && (
            <div className={media({isAboveText: showsText})}>{renderAttachments(message)}</div>
          )}
          {showsText &&
            (renderBody ? (
              renderBody(message)
            ) : (
              <span className={plainText}>{message.text}</span>
            ))}
          {isEdited && (
            <span
              aria-hidden="true"
              title={`Edited at ${formatMessageTime(message.editedAt ?? message.sentAt)}`}
              className={editedMark}>
              {EDITED_TEXT}
            </span>
          )}
        </>
      )}
    </div>
  );

  const body = (
    <>
      <div className={bubbleRow({isOwn})}>
        {bubbleBox}
        {keys.length > 0 && (
          <div className={actionsSlot({isOpen: isMenuOpen})}>
            <MessageActionsMenu
              message={message}
              keys={keys}
              describedBy={bubbleId}
              isOpen={isMenuOpen}
              onOpenChange={openMenu}
              handlers={handlers}
            />
          </div>
        )}
      </div>
      {tombstone === null && (
        <ReactionChips
          message={message}
          canReact={actions?.canReact ?? false}
          onReact={handlers.onReact}
        />
      )}
    </>
  );

  const receiptRow = receipt && (
    <div className={receiptLine}>
      <span className={receiptText({isFailed: receipt.canRetry})}>
        {receipt.canRetry && <VisuallyHidden elementType="span">, </VisuallyHidden>}
        {receipt.label}
      </span>
      {receipt.canRetry && onRetry && (
        <ActionButton
          isQuiet
          aria-describedby={bubbleId}
          onPress={() => onRetry(message.id)}>
          <Text>Try again</Text>
        </ActionButton>
      )}
      {receipt.canRetry && onDiscard && (
        <ActionButton
          isQuiet
          aria-describedby={bubbleId}
          onPress={() => onDiscard(message.id)}>
          <Text>Discard</Text>
        </ActionButton>
      )}
    </div>
  );

  const className = item({isOwn, isGroupStart, isFirstInDay});
  if (isGroupStart && !isOwn) {
    return (
      <li
        id={elementId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onContextMenu={onContextMenu}
        className={className}>
        <div className={groupStart}>
          <PersonAvatar
            name={message.authorName}
            id={message.authorId}
            photo={message.authorPhoto ?? null}
          />
          <div className={groupColumn}>
            {visibleHeader}
            {body}
          </div>
        </div>
      </li>
    );
  }
  return (
    <li
      id={elementId}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onContextMenu={onContextMenu}
      className={className}>
      {visibleHeader}
      {body}
      {receiptRow}
    </li>
  );
}, sameItem);

/**
 * Whether a message's props are the same as last time: all by identity but its actions, which
 * `actionsFor` builds afresh each render and which are the same when they allow the same things.
 */
function sameItem(before: MessageItemProps, after: MessageItemProps): boolean {
  const keys = Object.keys(after) as (keyof MessageItemProps)[];
  if (keys.length !== Object.keys(before).length) return false;
  return keys.every(key =>
    key === 'actions' ? sameActions(before.actions, after.actions) : before[key] === after[key]
  );
}

function sameActions(a: ChatMessageActions | null, b: ChatMessageActions | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = Object.keys(b) as (keyof ChatMessageActions)[];
  return keys.length === Object.keys(a).length && keys.every(key => a[key] === b[key]);
}
