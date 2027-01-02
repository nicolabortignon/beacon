import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ComponentRef,
  type ReactNode,
} from 'react';
import {
  AccessibilityInfo,
  FlatList,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  type FlatListProps,
  type LayoutChangeEvent,
  type ListRenderItemInfo,
  type ListViewToken,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { ActionSheet } from './ActionSheet';
import { Avatar } from './Avatar';
import { Button } from './Button';
import { focusRingStyle, useFocusRing } from './focusRing';
import { ProgressCircle } from './ProgressCircle';
import { boxShadow } from './shadow';
import {
  BUBBLE_MAX_WIDTH_RATIO,
  EDITED_TEXT,
  RETRY_LABEL,
  appendsOwnMessage,
  bubbleColors,
  cutText,
  firstUnreadMessageId,
  isEdited,
  messageActionItems,
  messageActionsTitle,
  sheetMessageGone,
  quoteColors,
  quoteContent,
  reactionChipLabel,
  reactionChipText,
  spokenContent,
  initialRowsToRender,
  isNearEnd,
  messageAvatar,
  messageParts,
  newMessageAnnouncement,
  openingStep,
  QUOTE_FOCUS_RETRY_MS,
  quoteFocusStep,
  shouldLoadOlder,
  showsNewMessages,
  startLine,
  threadColors,
  threadRows,
  tombstoneColors,
  typingText,
  announcesTyping,
  unreadLineColors,
  type ChatMessage,
  type ChatMessageActionItem,
  type ChatMessageActionKey,
  type ChatMessageActions,
  type ChatMessageQuote,
  type ChatThreadRow,
} from './chatThreadModel';
import { Text } from './Text';
import { useTheme } from './theme';
import { ToggleButton } from './ToggleButton';

export interface ChatThreadProps {
  /** The conversation's messages, oldest first. */
  messages: readonly ChatMessage[];
  /**
   * The time now, for the day separators ("Today", "Yesterday"). Pass a clock that ticks, such as the
   * app's `useNow()`, so the labels move on at midnight; defaults to the time of the render.
   */
  now?: Date | number;
  /**
   * Names of the people typing, not counting the signed-in person: "Ada Lovelace is typing…", two
   * names, then "Several people are typing…", on a line under the last message. The app decides who
   * (and when each stops); the thread only shows them.
   */
  typingNames?: readonly string[];
  /**
   * Keeps the typing line's place under the last message while nobody is typing, so the line comes
   * and goes without moving the messages (Betelgeuse). For conversations where people can type;
   * without it, the line takes its place only while it shows.
   */
  reservesTypingLine?: boolean;
  /** Sends a failed message again: called with its id from its "Try again" action. */
  onRetry?: (messageId: string) => void;
  /** Called when the person scrolls up to the oldest loaded message, to load older ones. */
  onLoadOlder?: () => void;
  /** Whether older messages remain; `onLoadOlder` isn't called once this is false. Defaults to true. */
  hasOlder?: boolean;
  /** While older messages load: a spinner shows at the top, and `onLoadOlder` isn't called again. */
  isLoadingOlder?: boolean;
  /**
   * Draws a message's body inside its bubble (e.g. Beacon Markdown); defaults to its plain text. Not
   * asked for a deleted message, which shows its tombstone instead.
   */
  renderBody?: (message: ChatMessage) => ReactNode;
  /**
   * Draws the attachments of a message that has an `attachmentSummary`, under its bubble (the app's
   * image grid and file rows). They're their own elements for screen readers, after the message's;
   * when nothing else of the message shows, `context.label` is its label, for the first of them to
   * say. Like `renderBody`, keep it the same function: a message's attachments never change. Not
   * asked for a deleted message. Without it, a message with only attachments says what they are in
   * its bubble.
   */
  renderAttachments?: (message: ChatMessage, context: ChatAttachmentsContext) => ReactNode;
  /**
   * The reader's last read message, as it was when the conversation opened. The "Unread messages"
   * line goes before the first message after it that someone else sent, and the thread opens with
   * that line near the top. Keep passing this same value while the screen marks messages read, so
   * the line stays where it was; the next time the conversation opens, pass the new one. No line
   * when it's left out, isn't among the loaded messages, or nobody else has written since.
   */
  lastReadMessageId?: string;
  /**
   * What the reader may do with each message (the app's `messageActions`, and Eltanin's rule for
   * reporting). Each action shows in the message's actions sheet (a long press) and as one of its
   * accessibility actions when its handler below is given too. Without it, messages have no actions.
   * Keep it the same function while nothing it depends on changes: rows are drawn again when it does.
   */
  actionsFor?: (message: ChatMessage) => ChatMessageActions;
  /** "Reply": the app puts the composer in reply mode. */
  onReply?: (messageId: string) => void;
  /** "React": the app shows the reactions to choose from (posts' picker). */
  onAddReaction?: (messageId: string) => void;
  /**
   * A reaction chip pressed: the reader's reaction becomes `type`, or none (`null`) when the chip was
   * theirs. Chips are off while `actionsFor` says the message can't be reacted to; their long press
   * (`onShowReactions`) still works then.
   */
  onReact?: (messageId: string, type: string | null) => void;
  /** A long press on a reaction chip ("Show who reacted" to screen readers): the app shows who reacted. */
  onShowReactions?: (messageId: string) => void;
  /** "Edit": the app puts the composer in edit mode. */
  onEdit?: (messageId: string) => void;
  /** "Delete": the app asks first (the platform's alert), then deletes it. */
  onDelete?: (messageId: string) => void;
  /** "Copy text": the app copies its text. */
  onCopy?: (messageId: string) => void;
  /** "Report", last (Eltanin): shown only when given, for messages `actionsFor` says may be reported. */
  onReport?: (messageId: string) => void;
  /**
   * A quote pressed whose message isn't loaded: load it (up to 5 older pages) and resolve whether it
   * now is; the thread then goes to it. A loaded one the thread goes to by itself, and screen readers
   * then land on it.
   */
  onOpenQuote?: (targetId: string) => Promise<boolean> | void;
  /** The bottom safe-area inset, for the actions sheet (ui-native doesn't read it itself). */
  sheetBottomInset?: number;
  /**
   * A first line above the oldest message, once no older ones remain (`hasOlder` false): where the
   * reader's history starts, as `@beacon/core`'s `threadStartNote` says it. Subdued `meta` text,
   * centred; it scrolls with the messages but isn't one of them.
   */
  startNote?: string;
  style?: StyleProp<ViewStyle>;
}

/** What `renderAttachments` is told about where a message's attachments go. */
export interface ChatAttachmentsContext {
  /**
   * The message's accessible label ("Ada Lovelace, 14:05: Photo") when nothing else of it shows (it
   * continues its group and has no text), for the first attachment to say before its own; null
   * when the message's own element says it.
   */
  readonly label: string | null;
  /**
   * Opens the message's actions sheet: give it to each attachment's long press, as a long press on
   * the bubble does. Undefined when the message has no actions.
   */
  readonly onLongPress?: () => void;
  /**
   * The message's actions for screen readers, with `onAccessibilityAction`, when `label` is given:
   * the first attachment then stands for the message, so it offers them. Undefined otherwise.
   */
  readonly accessibilityActions?: readonly AccessibilityActionInfo[];
  readonly onAccessibilityAction?: (event: AccessibilityActionEvent) => void;
  /**
   * With `label`: give it as the first attachment's `ref`. That element then stands for the message
   * when the thread moves screen-reader focus to it (after going to a quote, or closing its actions
   * sheet). Undefined otherwise.
   */
  readonly focusRef?: (node: ComponentRef<typeof View> | null) => void;
}

/** What counts as a message's row being on screen, for moving focus to a quoted message. */
const VIEWABILITY = { itemVisiblePercentThreshold: 10 } as const;

/** The accessibility action for going to a reply's quoted message. */
const OPEN_QUOTE_ACTION = { name: 'openQuote', label: 'Go to the quoted message' } as const;

/** What each row is given to offer its message's actions. */
interface RowActions {
  /** The message's actions, in order; none for a tombstone, or when the app gave no `actionsFor`. */
  readonly itemsFor: (message: ChatMessage) => ChatMessageActionItem[];
  /** Whether the message may be reacted to: its chips are on. */
  readonly canReact: (message: ChatMessage) => boolean;
  readonly openSheet: (message: ChatMessage, items: readonly ChatMessageActionItem[]) => void;
  readonly run: (messageId: string, key: ChatMessageActionKey) => void;
  readonly react: ((messageId: string, type: string | null) => void) | undefined;
  readonly showReactions: ((messageId: string) => void) | undefined;
  readonly openQuote: (targetId: string) => void;
  /** Each message's element, for moving screen-reader focus to it (after going to a quote, or a sheet). */
  readonly register: (messageId: string, node: MessageNode | null) => void;
}

/** A message's element, for moving screen-reader focus to it. */
type MessageNode = ComponentRef<typeof View>;

const AVATAR_SIZE = 32;
const BUBBLE_MAX_WIDTH = `${BUBBLE_MAX_WIDTH_RATIO * 100}%` as const;
/** A tombstone's dashed outline, in points. */
const TOMBSTONE_BORDER = 1;

type CellProps = ComponentProps<NonNullable<FlatListProps<ChatThreadRow>['CellRendererComponent']>>;

/** Tells the thread where the unread line's row was laid out in the list's content. */
const UnreadLineLayout = createContext<((y: number) => void) | null>(null);

/**
 * A conversation: day separators, messages grouped by author in bubbles, the receipt under the last
 * own message, and who's typing. The latest message sits at the bottom, next to the composer.
 *
 * A normal (not inverted) FlatList, so screen readers meet the messages oldest first, each day's
 * header before its messages, in the same order as on screen. An inverted list keeps to the bottom
 * by itself, but it reverses that reading order, which puts each day header after its own messages.
 * Instead the list follows the latest message while the person is at it (and when they send one),
 * and `maintainVisibleContentPosition` holds their place when older messages load above.
 *
 * New messages from other people are announced to screen readers as they arrive. If the person has
 * scrolled up when one arrives, a "New messages" button takes them to the latest, as on the web.
 *
 * A deleted message keeps its place, group and time as a tombstone: no bubble fill, a dashed outline,
 * and "Removed by a moderator" (or "This message was deleted" for its author's own deletion), which
 * is also what screen readers hear after its author and time. It takes no actions.
 *
 * A message's attachments go under its bubble, drawn by `renderAttachments` (the app's image grid
 * and file rows), each image and file an element of its own after the message's; a message with
 * only attachments has no bubble.
 *
 * With `lastReadMessageId`, an "Unread messages" line (a header for screen readers) marks where the
 * unread messages start, and the thread opens with it 12 points below the top of the view, or at the
 * latest message when everything from the line down fits. After that it follows the latest message
 * as usual.
 *
 * Message actions (Bellatrix): a long press on a message (its bubble, header or attachments) opens an
 * `ActionSheet` of what `actionsFor` allows and the app handles: Reply, React, Edit, Delete, Copy text,
 * and Report last. Screen readers get the same items as the message's accessibility actions (VoiceOver
 * and TalkBack custom actions), so nothing needs a long press. Focus goes back to the message when the
 * sheet closes without an action, or after Copy text. The sheet closes by itself if its message is
 * deleted (or leaves the thread) while it's open.
 *
 * A reply shows its quote at the top of its bubble: the quoted message's author and text, "Message
 * deleted", or "Earlier message" (nothing about it). Pressing it (or the message's "Go to the quoted
 * message" action) scrolls to the original and moves screen-reader focus there, asking the app to load
 * it first if it isn't loaded. An edited message says "Edited" by its time. Reactions are chips under
 * it (S2 toggle buttons, the reader's own on), which toggle the reader's reaction; a long press on one
 * shows who reacted.
 *
 * With `startNote`, a first line sits above the oldest message once there are no older ones: text
 * in the list's header rather than a row, so screen readers reach it before the first message.
 *
 * Typing (Betelgeuse): `typingNames` shows "Ada Lovelace is typing…" under the last message, in
 * Geist Mono `meta` text, with no animated dots (S2 has no typing indicator: it's text). Screen
 * readers hear it once as it appears (a polite live region on Android; on iOS an announcement, at
 * most every 30 seconds) and never as it's kept up; focus and scrolling stay where they are, and
 * with `reservesTypingLine` the messages don't move as it comes and goes.
 */
export function ChatThread({
  messages,
  now,
  typingNames = [],
  reservesTypingLine = false,
  onRetry,
  onLoadOlder,
  hasOlder = true,
  isLoadingOlder = false,
  renderBody,
  renderAttachments,
  lastReadMessageId,
  actionsFor,
  onReply,
  onAddReaction,
  onReact,
  onShowReactions,
  onEdit,
  onDelete,
  onCopy,
  onReport,
  onOpenQuote,
  sheetBottomInset,
  startNote,
  style,
}: ChatThreadProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;

  // Day labels change only with the calendar day, so the rows are rebuilt at midnight, not every tick.
  const clock = new Date(now ?? Date.now());
  const today = new Date(clock.getFullYear(), clock.getMonth(), clock.getDate()).getTime();
  const firstUnreadId = useMemo(() => firstUnreadMessageId(messages, lastReadMessageId), [messages, lastReadMessageId]);
  const rows = useMemo(() => threadRows(messages, today, firstUnreadId), [messages, today, firstUnreadId]);
  const unreadIndex = useMemo(() => rows.findIndex((row) => row.kind === 'unread'), [rows]);
  const typing = typingText(typingNames);
  const typingLineHeight = theme.textStyle('meta').lineHeight ?? 0;
  const firstLine = startLine(startNote, hasOlder);

  const list = useRef<FlatList<ChatThreadRow>>(null);
  // Whether the thread keeps the latest message in view as messages arrive or the keyboard opens.
  const following = useRef(true);
  // Whether the list has scrolled since the opening jump (to the unread line or the latest message).
  const hasScrolled = useRef(false);
  // Whether the thread has made that jump, once it had messages to show.
  const opened = useRef(false);
  const viewportHeight = useRef(0);
  const contentHeight = useRef(0);
  // Where the unread line's row starts in the list's content, once it's been laid out.
  const unreadRowY = useRef<number | null>(null);
  const shown = useRef<readonly ChatMessage[] | null>(null);
  // Someone else's message arrived while the reader had scrolled up (the web thread has the same).
  const [newMessages, setNewMessages] = useState(false);
  // The rows drawn at first, kept from the opening on so they don't grow as older pages load above.
  const [openedWithRows, setOpenedWithRows] = useState<number | null>(null);
  const initialRows = initialRowsToRender(rows.length, unreadIndex, openedWithRows);

  // Before the new rows are laid out, so the size change that follows already knows to follow.
  useLayoutEffect(() => {
    const previous = shown.current;
    shown.current = messages;
    if (appendsOwnMessage(previous, messages)) following.current = true;
    setNewMessages((wasShowing) => showsNewMessages(wasShowing, previous, messages, following.current));
    const announcement = newMessageAnnouncement(previous, messages);
    // Queued, so it doesn't cut off whatever the screen reader is saying.
    if (announcement !== null) AccessibilityInfo.announceForAccessibilityWithOptions(announcement, { queue: true });
  }, [messages]);

  // The typing line, read out on iOS when it appears, at most every 30 seconds (Android's screen
  // readers say it by themselves: the line is a polite live region). Queued, as messages are.
  const shownTyping = useRef<string | null>(null);
  const typingAnnouncedAt = useRef<number | null>(null);
  useEffect(() => {
    const previous = shownTyping.current;
    shownTyping.current = typing;
    if (Platform.OS !== 'ios' || typing === null) return;
    const at = Date.now();
    if (!announcesTyping(previous, typing, typingAnnouncedAt.current, at)) return;
    typingAnnouncedAt.current = at;
    AccessibilityInfo.announceForAccessibilityWithOptions(typing, { queue: true });
  }, [typing]);

  const showLatest = () => list.current?.scrollToEnd({ animated: false });

  /**
   * Shows the messages for the first time, as `openingStep` decides: with the unread line near the
   * top if there is one and what follows it doesn't fit in the view, otherwise at the latest message.
   * Called as the view, the content and the line's row are laid out; a commit reports them in that
   * order, so by the line's report the other two are up to date.
   */
  const open = () => {
    if (opened.current) return;
    const lineRowY = unreadRowY.current;
    const step = openingStep({
      hasRows: rows.length > 0,
      hasLine: unreadIndex !== -1,
      // The line itself is drawn below its row's top padding.
      lineY: lineRowY === null ? null : lineRowY + spacing[400],
      contentHeight: contentHeight.current,
      viewportHeight: viewportHeight.current,
    });
    switch (step.kind) {
      case 'wait':
        // Waiting for the line to be measured: stay put rather than follow the latest message.
        if (unreadIndex !== -1) following.current = false;
        return;
      case 'offset':
        opened.current = true;
        setOpenedWithRows(initialRows);
        following.current = false;
        list.current?.scrollToOffset({ offset: step.offset, animated: false });
        return;
      case 'latest':
        opened.current = true;
        setOpenedWithRows(initialRows);
        following.current = true;
        showLatest();
    }
  };

  // The cells report the line's layout through a context whose value never changes, so it calls the
  // latest render's `open`.
  const openLatest = useRef(open);
  useLayoutEffect(() => {
    openLatest.current = open;
  });
  const handleUnreadLineLayout = useCallback((y: number) => {
    unreadRowY.current = y;
    openLatest.current();
  }, []);

  const handleLayout = (event: LayoutChangeEvent) => {
    const { height } = event.nativeEvent.layout;
    const changed = height !== viewportHeight.current;
    viewportHeight.current = height;
    if (!opened.current) open();
    // The keyboard opening shrinks the thread: keep the latest message above it.
    else if (changed && following.current) showLatest();
  };

  const handleContentSizeChange = (_width: number, height: number) => {
    contentHeight.current = height;
    if (!opened.current) open();
    else if (following.current) showLatest();
  };

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    lastScrollAt.current = Date.now();
    following.current = isNearEnd(event.nativeEvent);
    if (following.current) setNewMessages(false);
    if (opened.current) hasScrolled.current = true;
  };

  const jumpToLatest = () => {
    following.current = true;
    setNewMessages(false);
    list.current?.scrollToEnd({ animated: true });
  };

  const handleStartReached = () => {
    if (onLoadOlder === undefined) return;
    const fitsViewport = contentHeight.current <= viewportHeight.current + 1;
    if (shouldLoadOlder({ hasOlder, isLoadingOlder, hasScrolled: hasScrolled.current, fitsViewport })) onLoadOlder();
  };

  // Message actions. Handlers are read when they run, so rows needn't be drawn again when they change;
  // only which of them were given, and `actionsFor`, decide which actions each row offers.
  const handlers = useRef({ onReply, onAddReaction, onEdit, onDelete, onCopy, onReport, onOpenQuote });
  useLayoutEffect(() => {
    handlers.current = { onReply, onAddReaction, onEdit, onDelete, onCopy, onReport, onOpenQuote };
  });
  const [hasReply, hasReact, hasEdit, hasDelete, hasCopy, hasReport] = [onReply, onAddReaction, onEdit, onDelete, onCopy, onReport].map((handler) => handler !== undefined);
  const handledFlags = useMemo(
    () => ({ reply: hasReply === true, react: hasReact === true, edit: hasEdit === true, delete: hasDelete === true, copy: hasCopy === true, report: hasReport === true }),
    [hasReply, hasReact, hasEdit, hasDelete, hasCopy, hasReport],
  );
  const itemsFor = useCallback(
    (message: ChatMessage) => (actionsFor === undefined ? [] : messageActionItems(message, actionsFor(message), handledFlags)),
    [actionsFor, handledFlags],
  );
  const canReact = useCallback((message: ChatMessage) => actionsFor?.(message).canReact === true, [actionsFor]);

  // Each message's element, for moving screen-reader focus to it.
  const nodes = useRef(new Map<string, MessageNode>());
  const register = useCallback((messageId: string, node: MessageNode | null) => {
    if (node === null) nodes.current.delete(messageId);
    else nodes.current.set(messageId, node);
  }, []);
  const focusMessage = useCallback((messageId: string) => {
    setTimeout(() => {
      const node = nodes.current.get(messageId);
      if (node !== undefined) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
    }, 0);
  }, []);

  // Going to a quoted message, screen-reader focus follows once it's drawn, on screen and the scroll
  // has settled (`quoteFocusStep`), checked as rows come into view and every 100 ms meanwhile, not
  // after a fixed delay that a slow or fallback scroll could outlast.
  const lastScrollAt = useRef<number | null>(null);
  const viewableIds = useRef(new Set<string>());
  const quoteFocus = useRef<{ readonly messageId: string; readonly requestedAt: number } | null>(null);
  const quoteFocusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const checkQuoteFocus = useRef(() => {});
  checkQuoteFocus.current = () => {
    const pending = quoteFocus.current;
    if (pending === null) return;
    const node = nodes.current.get(pending.messageId);
    const step = quoteFocusStep({
      requestedAt: pending.requestedAt,
      now: Date.now(),
      lastScrollAt: lastScrollAt.current,
      viewable: viewableIds.current.has(pending.messageId),
      mounted: node !== undefined,
    });
    if (step === 'wait') {
      if (quoteFocusTimer.current === null) {
        quoteFocusTimer.current = setTimeout(() => {
          quoteFocusTimer.current = null;
          checkQuoteFocus.current();
        }, QUOTE_FOCUS_RETRY_MS);
      }
      return;
    }
    quoteFocus.current = null;
    if (step === 'focus' && node !== undefined) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
  };
  const focusQuoted = useCallback((messageId: string) => {
    quoteFocus.current = { messageId, requestedAt: Date.now() };
    lastScrollAt.current = null;
    checkQuoteFocus.current();
  }, []);
  // Stable, as FlatList requires.
  const handleViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ListViewToken[] }) => {
    viewableIds.current = new Set(viewableItems.map((token) => token.key));
    checkQuoteFocus.current();
  }).current;
  useEffect(
    () => () => {
      if (quoteFocusTimer.current !== null) clearTimeout(quoteFocusTimer.current);
    },
    [],
  );

  const [sheet, setSheet] = useState<{ readonly message: ChatMessage; readonly items: readonly ChatMessageActionItem[] } | null>(null);
  const [sheetVisible, setSheetVisible] = useState(false);
  // Whether the sheet's choice moves focus elsewhere (the composer, a picker, an alert).
  const sheetChoice = useRef<ChatMessageActionKey | null>(null);
  const openSheet = useCallback((message: ChatMessage, items: readonly ChatMessageActionItem[]) => {
    sheetChoice.current = null;
    setSheet({ message, items });
    setSheetVisible(true);
  }, []);
  // Its message deleted (or gone) while the sheet is open: the sheet closes rather than act on nothing,
  // and focus goes back to the message, whose tombstone says what happened.
  useEffect(() => {
    if (sheetVisible && sheet !== null && sheetMessageGone(sheet.message, messages)) setSheetVisible(false);
  }, [messages, sheet, sheetVisible]);
  const run = useCallback((messageId: string, key: ChatMessageActionKey) => {
    const current = handlers.current;
    const handler = { reply: current.onReply, react: current.onAddReaction, edit: current.onEdit, delete: current.onDelete, copy: current.onCopy, report: current.onReport }[key];
    handler?.(messageId);
  }, []);

  // A quote whose message the app is loading: the thread goes to it once it's among the rows.
  const pendingQuote = useRef<string | null>(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const scrollToMessage = useCallback(
    (messageId: string) => {
      const index = rowsRef.current.findIndex((row) => row.kind === 'message' && row.key === messageId);
      if (index === -1) return false;
      following.current = false;
      list.current?.scrollToIndex({ index, viewPosition: 0.3, animated: true });
      // Once it's there, screen readers land on the original.
      focusQuoted(messageId);
      return true;
    },
    [focusQuoted],
  );
  const openQuote = useCallback(
    (targetId: string) => {
      if (scrollToMessage(targetId)) return;
      const load = handlers.current.onOpenQuote;
      if (load === undefined) return;
      pendingQuote.current = targetId;
      void Promise.resolve(load(targetId)).then((found) => {
        // Not found: forget it, so it doesn't jump there whenever it's loaded later.
        if (found !== true && pendingQuote.current === targetId) pendingQuote.current = null;
      });
    },
    [scrollToMessage],
  );
  useLayoutEffect(() => {
    const target = pendingQuote.current;
    if (target !== null && scrollToMessage(target)) pendingQuote.current = null;
  }, [rows, scrollToMessage]);

  const handleScrollToIndexFailed = (info: { index: number; averageItemLength: number }) => {
    // The row isn't measured yet: go near it, then try again once it's drawn.
    list.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
    setTimeout(() => list.current?.scrollToIndex({ index: info.index, viewPosition: 0.3, animated: true }), 100);
  };

  const rowActions = useMemo<RowActions>(
    () => ({ itemsFor, canReact, openSheet, run, react: onReact, showReactions: onShowReactions, openQuote, register }),
    [itemsFor, canReact, openSheet, run, onReact, onShowReactions, openQuote, register],
  );

  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<ChatThreadRow>) =>
      item.kind === 'day' ? (
        <DaySeparator label={item.label} />
      ) : item.kind === 'unread' ? (
        <UnreadSeparator label={item.label} />
      ) : (
        <MessageRow
          message={item.message}
          groupStart={item.groupStart}
          time={item.time}
          label={item.label}
          tombstone={item.tombstone}
          receipt={item.receipt?.text ?? null}
          failed={item.receipt?.failed ?? false}
          onRetry={onRetry}
          renderBody={renderBody}
          renderAttachments={renderAttachments}
          actions={rowActions}
        />
      ),
    [onRetry, renderBody, renderAttachments, rowActions],
  );

  return (
    <View style={[{ flex: 1, backgroundColor: threadColors(colors).background }, style]}>
      <UnreadLineLayout.Provider value={handleUnreadLineLayout}>
        <FlatList
          ref={list}
          data={rows}
          keyExtractor={keyOf}
          renderItem={renderItem}
          CellRendererComponent={ThreadCell}
          // As far as the unread line, whose position the opening jump needs; capped once open.
          initialNumToRender={initialRows}
          // A short conversation sits at the bottom, next to the composer.
          contentContainerStyle={{ flexGrow: 1, justifyContent: 'flex-end', paddingBottom: spacing[200] }}
          ListHeaderComponent={
            firstLine !== null ? (
              <Text variant="meta" tone="subdued" style={{ textAlign: 'center', paddingHorizontal: spacing[300], paddingTop: spacing[400] }}>
                {firstLine}
              </Text>
            ) : undefined
          }
          ListFooterComponent={
            // Always there, so Android's screen readers hear the line as it comes (a live region says
            // what changes inside it); readable when someone moves to it. With `reservesTypingLine`
            // its place is kept, so the messages don't move as it comes and goes.
            <View
              accessibilityLiveRegion="polite"
              // A live region must be a real view: Android mustn't flatten it away while it's empty.
              collapsable={false}
              style={
                typing !== null || reservesTypingLine
                  ? { paddingHorizontal: spacing[300], paddingTop: spacing[200], minHeight: spacing[200] + typingLineHeight }
                  : undefined
              }
            >
              {typing !== null ? <Text variant="meta">{typing}</Text> : null}
            </View>
          }
          maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
          onStartReached={handleStartReached}
          onStartReachedThreshold={0.5}
          onLayout={handleLayout}
          onContentSizeChange={handleContentSizeChange}
          onScroll={handleScroll}
          onScrollToIndexFailed={handleScrollToIndexFailed}
          onViewableItemsChanged={handleViewableItemsChanged}
          viewabilityConfig={VIEWABILITY}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        />
      </UnreadLineLayout.Provider>
      {newMessages ? (
        // Neutral, not accent: the Send button is the view's one accent element.
        <View style={{ position: 'absolute', bottom: spacing[200], left: 0, right: 0, alignItems: 'center' }}>
          <Button variant="primary" onPress={jumpToLatest} accessibilityHint="Goes to the latest message" style={{ boxShadow: boxShadow(theme.shadows.elevated) }}>
            New messages
          </Button>
        </View>
      ) : null}
      {isLoadingOlder ? (
        // Over the list rather than in it, so it doesn't move the messages the person is reading.
        <View style={{ position: 'absolute', top: spacing[200], left: 0, right: 0, alignItems: 'center', pointerEvents: 'none' }}>
          <View style={{ padding: spacing[100], borderRadius: 9999, backgroundColor: colors.backgroundElevated }}>
            <ProgressCircle label="Loading older messages" />
          </View>
        </View>
      ) : null}
      {actionsFor !== undefined ? (
        <ActionSheet
          visible={sheetVisible && sheet !== null}
          title={sheet === null ? undefined : messageActionsTitle(sheet.message)}
          message={sheet === null ? undefined : sheetExcerpt(sheet.message)}
          actions={(sheet?.items ?? []).map((item) => ({
            key: item.key,
            label: item.label,
            destructive: item.destructive,
            accessibilityHint: item.hint,
            onPress: () => {
              sheetChoice.current = item.key;
              if (sheet !== null) run(sheet.message.id, item.key);
            },
          }))}
          onClose={() => setSheetVisible(false)}
          onDismiss={() => {
            // Back to the message, unless what was chosen took focus somewhere else.
            const choice = sheetChoice.current;
            if (sheet !== null && (choice === null || choice === 'copy')) focusMessage(sheet.message.id);
          }}
          bottomInset={sheetBottomInset}
        />
      ) : null}
    </View>
  );
}

/** What the actions sheet shows under its title: the message's text, cut to a line or two. */
function sheetExcerpt(message: ChatMessage): string | undefined {
  const text = spokenContent(message).replace(/\s+/g, ' ').trim();
  return text === '' ? undefined : cutText(text, 100);
}

function keyOf(row: ChatThreadRow): string {
  return row.key;
}

/**
 * A list cell, as FlatList's own, except that the unread line's cell reports where it sits in the
 * list's content (a row's own layout is relative to its cell), for the opening jump.
 */
function ThreadCell({ item, style, onLayout, onFocusCapture, children }: CellProps) {
  const onUnreadLineLayout = useContext(UnreadLineLayout);
  const handleLayout = (event: LayoutChangeEvent) => {
    onLayout?.(event);
    onUnreadLineLayout?.(event.nativeEvent.layout.y);
  };
  return (
    <View style={style} onLayout={item.kind === 'unread' ? handleLayout : onLayout} onFocusCapture={onFocusCapture}>
      {children}
    </View>
  );
}

/** A day's label between hairlines, exposed to screen readers as a header. */
function DaySeparator({ label }: { label: string }) {
  const { colors, spacing } = useTheme();
  const rule = { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: colors.gray[300] };
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[200], paddingHorizontal: spacing[300], paddingTop: spacing[400] }}>
      <View style={rule} />
      <Text variant="meta" accessibilityRole="header">
        {label}
      </Text>
      <View style={rule} />
    </View>
  );
}

/**
 * "Unread messages" between rules, like a day separator: neutral, in Geist Mono 12 Medium, with darker
 * words and a stronger rule (see `unreadLineColors`). Exposed to screen readers as a header so they
 * can jump to it. Its top padding is the day separator's, which the opening jump allows for.
 */
function UnreadSeparator({ label }: { label: string }) {
  const { colors, spacing } = useTheme();
  const { text, rule } = unreadLineColors(colors);
  const line = { flex: 1, height: 1, backgroundColor: rule };
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[200], paddingHorizontal: spacing[300], paddingTop: spacing[400] }}>
      <View style={line} />
      <Text variant="metaStrong" accessibilityRole="header" style={{ color: text }}>
        {label}
      </Text>
      <View style={line} />
    </View>
  );
}

interface MessageRowProps {
  message: ChatMessage;
  groupStart: boolean;
  time: string;
  label: string;
  /** What a deleted message says in place of its bubble; null for one that's there. */
  tombstone: string | null;
  receipt: string | null;
  failed: boolean;
  onRetry?: (messageId: string) => void;
  renderBody?: (message: ChatMessage) => ReactNode;
  renderAttachments?: (message: ChatMessage, context: ChatAttachmentsContext) => ReactNode;
  actions: RowActions;
}

/**
 * One message: one element for screen readers, with the author, time, whether it was edited, its
 * quote, text, attachments and reactions in its label. A long press on it opens its actions sheet,
 * and it offers the same actions to screen readers. The receipt follows it; "Try again" is its own
 * button. A deleted message draws its tombstone where the bubble was: the same shape and padding,
 * with a dashed 1pt outline and no fill, and its words in Geist Mono `meta`. It takes no actions, and
 * shows no quote, "Edited", reactions, body renderer or receipt.
 *
 * Attachments go under the bubble, in line with it, outside the message's element so each image and
 * file is one of its own; a message with only attachments has no bubble (see `messageParts`), and
 * when it continues its group the first attachment carries its label and actions. Reaction chips come
 * last, each a toggle button of its own.
 */
const MessageRow = memo(function MessageRow({
  message,
  groupStart,
  time,
  label,
  tombstone,
  receipt,
  failed,
  onRetry,
  renderBody,
  renderAttachments,
  actions,
}: MessageRowProps) {
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  const bubble = bubbleColors(colors, message.isOwn);
  const thread = threadColors(colors);
  const { isOwn, id } = message;
  const parts = messageParts(message, { groupStart, canDrawAttachments: renderAttachments !== undefined });
  const quote = tombstone === null ? (message.quote ?? null) : null;
  const edited = isEdited(message);
  const reactions = tombstone === null ? (message.reactions ?? []).filter((reaction) => reaction.count > 0 || reaction.isMine) : [];
  // With nothing to draw in it, the bubble says what the attachments are (the thread can't draw them).
  const fallbackText = message.text.trim() === '' && !parts.attachments ? (message.attachmentSummary ?? '') : '';
  // A reply with only attachments has a bubble for its quote and nothing under it.
  const hasBody = message.text.trim() !== '' || fallbackText !== '' || quote === null;

  const items = actions.itemsFor(message);
  const quoteTarget = quote !== null && quote.state !== 'unavailable' && quote.targetId !== undefined ? quote.targetId : null;
  const accessibilityActions: AccessibilityActionInfo[] = items.map((item) => ({ name: item.key, label: item.label }));
  if (quoteTarget !== null) accessibilityActions.push(OPEN_QUOTE_ACTION);
  const openSheet = items.length > 0 ? () => actions.openSheet(message, items) : undefined;
  const handleAccessibilityAction = (event: AccessibilityActionEvent) => {
    const name = event.nativeEvent.actionName;
    if (name === OPEN_QUOTE_ACTION.name) {
      if (quoteTarget !== null) actions.openQuote(quoteTarget);
    } else if (items.some((item) => item.key === name)) actions.run(id, name as ChatMessageActionKey);
  };
  const a11y =
    accessibilityActions.length > 0 ? { accessibilityActions, onAccessibilityAction: handleAccessibilityAction } : { accessibilityActions: undefined, onAccessibilityAction: undefined };

  const register = actions.register;
  const setNode = useCallback((node: MessageNode | null) => register(id, node), [register, id]);
  const attachments = parts.attachments
    ? renderAttachments?.(message, {
        label: parts.labelOnAttachments ? label : null,
        onLongPress: openSheet,
        ...(parts.labelOnAttachments && accessibilityActions.length > 0 ? a11y : {}),
        // Nothing else of the message is drawn: its first attachment is its element for focus.
        ...(parts.labelOnAttachments ? { focusRef: setNode } : {}),
      })
    : null;
  const chipsOn = actions.react !== undefined && actions.canReact(message);

  return (
    // Groups are set apart; bubbles within a group stack tightly.
    <View style={{ paddingHorizontal: spacing[300], paddingTop: groupStart ? spacing[300] : spacing[50] }}>
      {groupStart || parts.bubble ? (
        <Pressable
          ref={setNode}
          accessible
          accessibilityLabel={label}
          {...a11y}
          onLongPress={openSheet}
          style={{ flexDirection: 'row', justifyContent: isOwn ? 'flex-end' : 'flex-start', gap: spacing[100] }}
        >
          {isOwn ? null : groupStart ? <Avatar {...messageAvatar(message)} size={AVATAR_SIZE} /> : <View style={{ width: AVATAR_SIZE }} />}
          <View style={{ flexShrink: 1, maxWidth: BUBBLE_MAX_WIDTH, alignItems: isOwn ? 'flex-end' : 'flex-start', gap: spacing[50] }}>
            {groupStart ? (
              <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: spacing[100] }}>
                {isOwn ? null : (
                  <Text variant="titleSm" numberOfLines={1} style={{ flexShrink: 1 }}>
                    {message.authorName}
                  </Text>
                )}
                <Text variant="meta">{time}</Text>
                {edited ? <Text variant="meta">{EDITED_TEXT}</Text> : null}
              </View>
            ) : null}
            {tombstone !== null ? (
              <Tombstone text={tombstone} />
            ) : parts.bubble ? (
              <View
                style={{
                  backgroundColor: bubble.background,
                  borderRadius: cornerRadius.large,
                  borderCurve: 'continuous',
                  paddingHorizontal: spacing[200],
                  paddingVertical: spacing[100],
                  gap: spacing[75],
                }}
              >
                {quote !== null ? (
                  <Quote quote={quote} onPress={quoteTarget === null ? undefined : () => actions.openQuote(quoteTarget)} onLongPress={openSheet} />
                ) : null}
                {!hasBody ? null : fallbackText !== '' ? (
                  <Text style={{ color: bubble.text }}>{fallbackText}</Text>
                ) : renderBody !== undefined ? (
                  renderBody(message)
                ) : (
                  <Text style={{ color: bubble.text }}>{message.text}</Text>
                )}
              </View>
            ) : null}
            {/* "Edited" goes by the time; a message further down its group has no time, so it goes under it. */}
            {edited && !groupStart ? <Text variant="meta">{EDITED_TEXT}</Text> : null}
          </View>
        </Pressable>
      ) : null}
      {attachments !== null && attachments !== undefined ? (
        // In line with the bubble: past the avatar's column for someone else's, at the end for your own.
        <View
          style={{
            flexDirection: 'row',
            justifyContent: isOwn ? 'flex-end' : 'flex-start',
            paddingLeft: isOwn ? 0 : AVATAR_SIZE + spacing[100],
            paddingTop: groupStart || parts.bubble ? spacing[50] : 0,
          }}
        >
          {attachments}
        </View>
      ) : null}
      {reactions.length > 0 ? (
        // In line with the bubble, as the attachments; the chips' touch targets reach above and below them.
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            justifyContent: isOwn ? 'flex-end' : 'flex-start',
            columnGap: spacing[75],
            paddingLeft: isOwn ? 0 : AVATAR_SIZE + spacing[100],
          }}
        >
          {reactions.map((reaction) => (
            <ToggleButton
              key={reaction.type}
              isSelected={reaction.isMine}
              isDisabled={!chipsOn}
              onChange={() => actions.react?.(id, reaction.isMine ? null : reaction.type)}
              onLongPress={actions.showReactions === undefined ? undefined : () => actions.showReactions?.(id)}
              longPressLabel="Show who reacted"
              accessibilityLabel={reactionChipLabel({ ...reaction, count: Math.max(reaction.count, reaction.isMine ? 1 : 0) })}
            >
              {reactionChipText({ ...reaction, count: Math.max(reaction.count, reaction.isMine ? 1 : 0) })}
            </ToggleButton>
          ))}
        </View>
      ) : null}
      {receipt !== null ? (
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'flex-end',
            alignItems: 'center',
            gap: spacing[50],
            paddingTop: spacing[50],
          }}
        >
          {/* "Not sent" is already in the message's label, so only sighted people need this copy. */}
          <Text variant="meta" style={{ color: failed ? thread.failed : thread.meta }} aria-hidden={failed}>
            {receipt}
          </Text>
          {failed && onRetry !== undefined ? (
            <RetryButton onPress={() => onRetry(message.id)} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
});

/**
 * A reply's quote at the top of its bubble. S2 gap: S2 has no quote (`Card` is too heavy in a bubble,
 * `InlineAlert` means an alert); composed from `Pressable` and `Text` with `quoteColors`: a 2pt rule,
 * the quoted message's author (`titleSm`), and its text on up to two lines (`bodySm`, subdued), or
 * "Message deleted"; "Earlier message" alone for one from before the reader's history began. Plain
 * text, never Markdown. Pressing it goes to the original. It's inside the message's element, whose
 * label reads it and whose "Go to the quoted message" action does the same for screen readers.
 */
function Quote({ quote, onPress, onLongPress }: { quote: ChatMessageQuote; onPress?: () => void; onLongPress?: () => void }) {
  const { colors, spacing } = useTheme();
  const { rule, title: titleColor, text: textColor } = quoteColors(colors);
  const { title, text } = quoteContent(quote);
  const unavailable = quote.state === 'unavailable';
  return (
    <Pressable
      // Part of the message's element: its label reads the quote, and its action goes to the original.
      accessible={false}
      importantForAccessibility="no"
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={onPress === undefined && onLongPress === undefined}
      style={({ pressed }) => ({ flexDirection: 'row', gap: spacing[100], opacity: pressed && onPress !== undefined ? 0.7 : 1 })}
    >
      <View style={{ width: 2, borderRadius: 1, backgroundColor: rule }} />
      <View style={{ flexShrink: 1, gap: spacing[25] }}>
        <Text variant={unavailable ? 'bodySm' : 'titleSm'} numberOfLines={1} style={{ color: unavailable ? textColor : titleColor }}>
          {title}
        </Text>
        {text !== null ? (
          <Text variant="bodySm" numberOfLines={2} style={{ color: textColor }}>
            {text}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

/**
 * Where a deleted message's bubble was: the bubble's shape as a dashed outline with no fill (the
 * outline takes its width from the padding, so the size stays the bubble's), and what happened in
 * neutral-subdued Geist Mono `meta`. Its words are in the row's label, which screen readers read.
 */
function Tombstone({ text }: { text: string }) {
  const { colors, spacing, cornerRadius } = useTheme();
  const tombstone = tombstoneColors(colors);
  return (
    <View
      style={{
        borderWidth: TOMBSTONE_BORDER,
        borderStyle: 'dashed',
        borderColor: tombstone.border,
        borderRadius: cornerRadius.large,
        borderCurve: 'continuous',
        paddingHorizontal: spacing[200] - TOMBSTONE_BORDER,
        paddingVertical: spacing[100] - TOMBSTONE_BORDER,
      }}
    >
      <Text variant="meta" style={{ color: tombstone.text }}>
        {text}
      </Text>
    </View>
  );
}

/** "Try again" under a message that wasn't sent, with S2's focus ring when it has keyboard focus. */
function RetryButton({ onPress }: { onPress: () => void }) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const thread = threadColors(colors);
  const { focusVisible, focusProps } = useFocusRing();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={RETRY_LABEL}
      accessibilityHint="Sends the message again"
      onPress={onPress}
      {...focusProps}
      style={({ pressed }) => [
        {
          minWidth: theme.minTouchTarget,
          minHeight: theme.minTouchTarget,
          paddingHorizontal: spacing[200],
          marginRight: -spacing[200],
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: theme.minTouchTarget / 2,
          backgroundColor: pressed ? colors.gray[200] : 'transparent',
        },
        focusRingStyle(colors, focusVisible),
      ]}
    >
      <Text variant="metaStrong" style={{ color: thread.action, textDecorationLine: 'underline' }}>
        {RETRY_LABEL}
      </Text>
    </Pressable>
  );
}
