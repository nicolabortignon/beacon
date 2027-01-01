import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  FlatList,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type ListRenderItemInfo,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { ProgressCircle } from './ActionButton';
import { Avatar } from './Avatar';
import { Button } from './Button';
import {
  RETRY_LABEL,
  appendsOwnMessage,
  bubbleColors,
  isNearEnd,
  newMessageAnnouncement,
  shouldLoadOlder,
  showsNewMessages,
  threadColors,
  threadRows,
  typingText,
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
  /** Draws a message's body inside its bubble (e.g. Beacon Markdown); defaults to its plain text. */
  renderBody?: (message: ChatMessage) => ReactNode;
  style?: StyleProp<ViewStyle>;
}

const AVATAR_SIZE = 32;

/** Rows drawn at first: a page of messages, so the opening jump to the latest message lands exactly. */
const INITIAL_ROWS = 50;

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
  style,
}: ChatThreadProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;

  // Day labels change only with the calendar day, so the rows are rebuilt at midnight, not every tick.
  const clock = new Date(now ?? Date.now());
  const today = new Date(clock.getFullYear(), clock.getMonth(), clock.getDate()).getTime();
  const rows = useMemo(() => threadRows(messages, today), [messages, today]);
  const typing = typingText(typingNames);

  const list = useRef<FlatList<ChatThreadRow>>(null);
  // Whether the thread keeps the latest message in view as messages arrive or the keyboard opens.
  const following = useRef(true);
  // Whether the list has scrolled since the opening jump to the latest message.
  const hasScrolled = useRef(false);
  const jumped = useRef(false);
  const viewportHeight = useRef(0);
  const contentHeight = useRef(0);
  const shown = useRef<readonly ChatMessage[] | null>(null);
  // Someone else's message arrived while the reader had scrolled up (the web thread has the same).
  const [newMessages, setNewMessages] = useState(false);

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

  const handleLayout = (event: LayoutChangeEvent) => {
    const { height } = event.nativeEvent.layout;
    const changed = height !== viewportHeight.current;
    viewportHeight.current = height;
    // The keyboard opening shrinks the thread: keep the latest message above it.
    if (changed && following.current) showLatest();
  };

  const handleContentSizeChange = (_width: number, height: number) => {
    contentHeight.current = height;
    if (following.current) {
      showLatest();
      jumped.current = true;
    }
  };

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    following.current = isNearEnd(event.nativeEvent);
    if (following.current) setNewMessages(false);
    if (jumped.current) hasScrolled.current = true;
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
      ) : (
        <MessageRow
          message={item.message}
          groupStart={item.groupStart}
          time={item.time}
          label={item.label}
          receipt={item.receipt?.text ?? null}
          failed={item.receipt?.failed ?? false}
          onRetry={onRetry}
          renderBody={renderBody}
        />
      ),
    [onRetry, renderBody],
  );

  return (
    <View style={[{ flex: 1, backgroundColor: threadColors(colors).background }, style]}>
      <FlatList
        ref={list}
        data={rows}
        keyExtractor={keyOf}
        renderItem={renderItem}
        initialNumToRender={Math.min(Math.max(rows.length, 10), INITIAL_ROWS)}
        // A short conversation sits at the bottom, next to the composer.
        contentContainerStyle={{ flexGrow: 1, justifyContent: 'flex-end', paddingBottom: spacing[200] }}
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
      {newMessages ? (
        // Neutral, not accent: the Send button is the view's one accent element.
        <View style={{ position: 'absolute', bottom: spacing[200], left: 0, right: 0, alignItems: 'center' }}>
          <Button variant="primary" onPress={jumpToLatest} accessibilityHint="Goes to the latest message">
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

interface MessageRowProps {
  message: ChatMessage;
  groupStart: boolean;
  time: string;
  label: string;
  receipt: string | null;
  failed: boolean;
  onRetry?: (messageId: string) => void;
  renderBody?: (message: ChatMessage) => ReactNode;
}

/**
 * One message: one element for screen readers, with the author, time and text in its label. The
 * receipt follows it; "Try again" is its own button.
 */
const MessageRow = memo(function MessageRow({ message, groupStart, time, label, receipt, failed, onRetry, renderBody }: MessageRowProps) {
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  const bubble = bubbleColors(colors, message.isOwn);
  const thread = threadColors(colors);
  const { isOwn } = message;

  return (
    // Groups are set apart; bubbles within a group stack tightly.
    <View style={{ paddingHorizontal: spacing[300], paddingTop: groupStart ? spacing[300] : spacing[50] }}>
      <View accessible accessibilityLabel={label} style={{ flexDirection: 'row', justifyContent: isOwn ? 'flex-end' : 'flex-start', gap: spacing[100] }}>
        {isOwn ? null : groupStart ? <Avatar name={message.authorName} size={AVATAR_SIZE} /> : <View style={{ width: AVATAR_SIZE }} />}
        <View style={{ flexShrink: 1, maxWidth: '80%', alignItems: isOwn ? 'flex-end' : 'flex-start', gap: spacing[50] }}>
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
          <View
            style={{
              backgroundColor: bubble.background,
              borderRadius: cornerRadius.large,
              borderCurve: 'continuous',
              paddingHorizontal: spacing[200],
              paddingVertical: spacing[100],
            }}
          >
            {renderBody !== undefined ? renderBody(message) : <Text style={{ color: bubble.text }}>{message.text}</Text>}
          </View>
        </View>
      </View>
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
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={RETRY_LABEL}
              accessibilityHint="Sends the message again"
              onPress={() => onRetry(message.id)}
              style={({ pressed }) => ({
                minWidth: theme.minTouchTarget,
                minHeight: theme.minTouchTarget,
                paddingHorizontal: spacing[200],
                marginRight: -spacing[200],
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: theme.minTouchTarget / 2,
                backgroundColor: pressed ? colors.gray[200] : 'transparent',
              })}
            >
              <Text variant="metaStrong" style={{ color: thread.action, textDecorationLine: 'underline' }}>
                {RETRY_LABEL}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
});
