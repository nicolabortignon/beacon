import {ActionButton, Button, ProgressCircle, Text} from '@react-spectrum/s2';
import ChevronDownIcon from '@react-spectrum/s2/icons/ChevronDown';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {measure} from '../layout' with {type: 'macro'};
import {metaFont} from '../meta' with {type: 'macro'};
import {
  Fragment,
  memo,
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
  type ChatMessageGroup,
  type ChatReceipt,
  dayLabel,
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
import {PersonAvatar} from '../PersonAvatar';
import {useNow} from '../useNow';

export interface ChatThreadProps {
  /** The conversation's messages, oldest first. */
  messages: readonly ChatMessage[];
  /** Names the scrollable message area, e.g. "Messages in Design team". */
  'aria-label': string;
  /** Who is typing now, shown (not announced) under the last message. */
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

const item = style<{isOwn: boolean; isGroupStart: boolean; isFirstInDay: boolean}>({
  display: 'flex',
  flexDirection: 'column',
  alignItems: {default: 'start', isOwn: 'end'},
  minWidth: 0,
  // Others' follow-on bubbles line up with the first, past the initials.
  paddingStart: {default: 40, isOwn: 0, isGroupStart: 0},
  marginTop: {default: 0, isGroupStart: {default: 12, isFirstInDay: 0}}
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

const receiptLine = style({display: 'flex', alignItems: 'center', gap: 4, marginTop: 2});

const receiptText = style<{isFailed: boolean}>({
  ...metaFont(),
  color: {default: 'neutral-subdued', isFailed: 'negative'}
});

const typing = style({
  margin: 0,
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
 *   text.
 * - Tokens: bubbles `gray-100` (others) and `informative-subtle` (the reader's), neutral text,
 *   `lg` radius, a `ButtonBorder` outline in forced colours; a deleted message's bubble a dashed
 *   1px `gray-400` outline with no fill; names in `ui` bold; times, day separators, receipts, the
 *   unread line, the first line (`startNote`) and a deleted message's words in Geist Mono 12/16,
 *   `neutral-subdued` (negative for "Not sent"); the unread line's rules in S2's medium Divider
 *   tokens.
 * - Behaviour: a labelled region that keyboard users can focus and scroll; each message is a list
 *   item that reads "Ada Lovelace, 14:05: Lunch?"; a deleted one keeps its place, group and time
 *   and reads "Ada Lovelace, 14:05: Removed by a moderator" (or "This message was deleted" when
 *   its author deleted it), with no receipt; the first line is text before the lists, read before
 *   the first message and never one of them; others' new messages are announced through the
 *   shared announcer, once; "New messages" and "Discard" take focus back to the region.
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
 * shared announcer; the typing line isn't. Give it a `key` per conversation.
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

  // The messages' buttons call the handlers given last, through functions that stay the same:
  // each message is drawn again only when it changes, not whenever the page around the thread
  // does (as a file uploads), even if that passes new handlers each time.
  const handlers = useRef({onRetry, onDiscard});
  useLayoutEffect(() => {
    handlers.current = {onRetry, onDiscard};
  });
  const retry = useCallback((messageId: string) => handlers.current.onRetry?.(messageId), []);
  const discard = useCallback((messageId: string) => {
    handlers.current.onDiscard?.(messageId);
    // The message and its button go: focus stays in the thread, where the reader was.
    scroller.current?.focus({preventScroll: true});
  }, []);

  function showLatest() {
    const element = scroller.current;
    if (!element) return;
    scrollToBottom(element);
    // The button goes: focus moves to the messages, where the reader was headed.
    element.focus({preventScroll: true});
  }

  return (
    <div className={frame}>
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
                          message={message}
                          isGroupStart={index === 0}
                          isFirstInDay={groupIndex === 0 && index === 0}
                          receipt={receiptFor(message, lastOwnId)}
                          onRetry={onRetry && retry}
                          onDiscard={onDiscard && discard}
                          renderBody={renderBody}
                          renderAttachments={renderAttachments}
                        />
                      ))
                    )}
                  </ol>
                </Fragment>
              ))}
            </div>
          ))}
          {typingLine && <p className={typing}>{typingLine}</p>}
        </div>
      </section>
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
  message: ChatMessage;
  isGroupStart: boolean;
  isFirstInDay: boolean;
  receipt: ChatReceipt | null;
  onRetry?: (messageId: string) => void;
  onDiscard?: (messageId: string) => void;
  renderBody?: (message: ChatMessage) => ReactNode;
  renderAttachments?: (message: ChatMessage) => ReactNode;
}

/**
 * One message, as a list item that reads "Ada Lovelace, 14:05: Lunch?" (or "You, …", with
 * ", Not sent" when it failed). The visible group header repeats that, so it's hidden from
 * screen readers. Its images and files come first in the bubble, then its text, if it has any. A
 * deleted message shows what its tombstone says in place of both. Drawn again only when its props
 * change.
 */
const MessageItem = memo(function MessageItem({
  message,
  isGroupStart,
  isFirstInDay,
  receipt,
  onRetry,
  onDiscard,
  renderBody,
  renderAttachments
}: MessageItemProps) {
  const bubbleId = useId();
  const {isOwn} = message;
  const time = formatMessageTime(message.sentAt);
  const tombstone = tombstoneText(message);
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

  const body = (
    <div id={bubbleId} className={bubble({isOwn, isRemoved: tombstone !== null})}>
      <VisuallyHidden elementType="span">
        {`${isOwn ? 'You' : message.authorName}, `}
        <time dateTime={message.sentAt}>{time}</time>
        {': '}
      </VisuallyHidden>
      {tombstone !== null ? (
        <span className={tombstoneLine}>{tombstone}</span>
      ) : (
        <>
          {showsMedia && (
            <div className={media({isAboveText: showsText})}>{renderAttachments(message)}</div>
          )}
          {showsText &&
            (renderBody ? (
              renderBody(message)
            ) : (
              <span className={plainText}>{message.text}</span>
            ))}
        </>
      )}
    </div>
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
      <li className={className}>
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
    <li className={className}>
      {visibleHeader}
      {body}
      {receiptRow}
    </li>
  );
});
