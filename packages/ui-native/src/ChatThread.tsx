import {
  createContext,
  memo,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import {
  AccessibilityInfo,
  FlatList,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type FlatListProps,
  type LayoutChangeEvent,
  type ListRenderItemInfo,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Avatar } from './Avatar';
import { Button } from './Button';
import { focusRingStyle, useFocusRing } from './focusRing';
import { ProgressCircle } from './ProgressCircle';
import { boxShadow } from './shadow';
import {
  BUBBLE_MAX_WIDTH_RATIO,
  RETRY_LABEL,
  appendsOwnMessage,
  bubbleColors,
  firstUnreadMessageId,
  initialRowsToRender,
  isNearEnd,
  messageAvatar,
  messageParts,
  newMessageAnnouncement,
  openingStep,
  shouldLoadOlder,
  showsNewMessages,
  startLine,
  threadColors,
  threadRows,
  tombstoneColors,
  typingText,
  unreadLineColors,
  type ChatMessage,
  type ChatThreadRow,
} from './chatThreadModel';
import { Text } from './Text';
import { useTheme } from './theme';

export interface ChatThreadProps {
  /** The conversation's messages, oldest first. */
  messages: readonly ChatMessage[];
  /**
   * The time now, for the day separators ("Today", "Yesterday"). Pass a clock that ticks, such as the
   * app's `useNow()`, so the labels move on at midnight; defaults to the time of the render.
   */
  now?: Date | number;
  /** Names of the people typing, not counting the signed-in person. */
  typingNames?: readonly string[];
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
}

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
 * With `startNote`, a first line sits above the oldest message once there are no older ones: text
 * in the list's header rather than a row, so screen readers reach it before the first message.
 */
export function ChatThread({
  messages,
  now,
  typingNames = [],
  onRetry,
  onLoadOlder,
  hasOlder = true,
  isLoadingOlder = false,
  renderBody,
  renderAttachments,
  lastReadMessageId,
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
        />
      ),
    [onRetry, renderBody, renderAttachments],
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
            typing !== null ? (
              // Visible, and readable when someone moves to it, but not announced: it changes too often.
              <Text variant="meta" style={{ paddingHorizontal: spacing[300], paddingTop: spacing[200] }}>
                {typing}
              </Text>
            ) : undefined
          }
          maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
          onStartReached={handleStartReached}
          onStartReachedThreshold={0.5}
          onLayout={handleLayout}
          onContentSizeChange={handleContentSizeChange}
          onScroll={handleScroll}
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
    </View>
  );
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
}

/**
 * One message: one element for screen readers, with the author, time and text in its label. The
 * receipt follows it; "Try again" is its own button. A deleted message draws its tombstone where the
 * bubble was: the same shape and padding, with a dashed 1pt outline and no fill, and its words in
 * Geist Mono `meta`. It's never pressable: no long-press actions, no body renderer, no receipt.
 *
 * Attachments go under the bubble, in line with it, outside the message's element so each image and
 * file is one of its own; a message with only attachments has no bubble (see `messageParts`), and
 * when it continues its group the first attachment carries its label.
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
}: MessageRowProps) {
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  const bubble = bubbleColors(colors, message.isOwn);
  const thread = threadColors(colors);
  const { isOwn } = message;
  const parts = messageParts(message, { groupStart, canDrawAttachments: renderAttachments !== undefined });
  // With nothing to draw in it, the bubble says what the attachments are (the thread can't draw them).
  const fallbackText = message.text.trim() === '' && !parts.attachments ? (message.attachmentSummary ?? '') : '';
  const attachments = parts.attachments ? renderAttachments?.(message, { label: parts.labelOnAttachments ? label : null }) : null;

  return (
    // Groups are set apart; bubbles within a group stack tightly.
    <View style={{ paddingHorizontal: spacing[300], paddingTop: groupStart ? spacing[300] : spacing[50] }}>
      {groupStart || parts.bubble ? (
        <View accessible accessibilityLabel={label} style={{ flexDirection: 'row', justifyContent: isOwn ? 'flex-end' : 'flex-start', gap: spacing[100] }}>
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
                }}
              >
                {fallbackText !== '' ? (
                  <Text style={{ color: bubble.text }}>{fallbackText}</Text>
                ) : renderBody !== undefined ? (
                  renderBody(message)
                ) : (
                  <Text style={{ color: bubble.text }}>{message.text}</Text>
                )}
              </View>
            ) : null}
          </View>
        </View>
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
