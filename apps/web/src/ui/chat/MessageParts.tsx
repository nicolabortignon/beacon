import {REACTION_EMOJI, REACTION_TYPES, type ReactionType} from '@beacon/core';
import {
  ActionButton,
  ActionMenu,
  DialogTrigger,
  Menu,
  MenuItem,
  MenuSection,
  Popover,
  SubmenuTrigger,
  Text,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  TooltipTrigger
} from '@react-spectrum/s2';
import CommentIcon from '@react-spectrum/s2/icons/Comment';
import CopyIcon from '@react-spectrum/s2/icons/Copy';
import DeleteIcon from '@react-spectrum/s2/icons/Delete';
import EditIcon from '@react-spectrum/s2/icons/Edit';
import EmojiIcon from '@react-spectrum/s2/icons/Emoji';
import ReportAbuseIcon from '@react-spectrum/s2/icons/ReportAbuse';
import UserGroupIcon from '@react-spectrum/s2/icons/UserGroup';
import {focusRing, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {type Key, useState} from 'react';
import {Button as AriaButton, VisuallyHidden} from 'react-aria-components';
import {ReactionPicker} from '../../posts/engagement/ReactionPicker';
import {REACTION_LABELS} from '../../posts/engagement/reactions';
import {
  type ChatMessage,
  type ChatMessageActions,
  type ChatQuote,
  quoteContent,
  quoteLabel,
  reactionChipLabel,
  reactionChips
} from './chatModel';

// The pieces Bellatrix adds to a message in ChatThread: the quote of what it answers, its reaction
// chips, and its actions menu. ChatThread's comment covers the thread as a whole.

/*
 * The reply quote at the top of a bubble.
 * - S2 gap (S2 1.9.0): considered `Card` (elevated and heavy inside a bubble), `InlineAlert`
 *   (announces itself as an alert: the wrong meaning), `Disclosure` (hides content: the wrong
 *   purpose) and `Link` (text only, no author line). Built on React Aria's `Button` with the
 *   style macro.
 * - Composes: React Aria `Button` (a quote that can go to its message) or a plain block (an
 *   "Earlier message", which can't), `VisuallyHidden`.
 * - Tokens: a 2px `gray-500` rule at its start (`ButtonText` in forced colours), `ui` type (14px,
 *   Switzer), the author bold in `neutral`, the text in `neutral-subdued`; `focusRing()`; a
 *   `gray-200` wash while hovered or pressed.
 * - Behaviour: a button named "Replying to Ada Lovelace: See you at 3" that goes to the quoted
 *   message; an "Earlier message" isn't pressable and reads "Replying to an earlier message".
 *   The text is plain text, never Markdown or HTML.
 * - Exit: an S2 quote or reply-preview component.
 */
const quoteBox = style({
  ...focusRing(),
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'start',
  boxSizing: 'border-box',
  width: 'full',
  minWidth: 0,
  marginBottom: 8,
  paddingStart: 8,
  paddingEnd: 4,
  paddingY: 2,
  borderWidth: 0,
  borderStartWidth: 2,
  borderStyle: 'solid',
  borderColor: {default: 'gray-500', forcedColors: 'ButtonText'},
  borderRadius: 'sm',
  backgroundColor: {default: 'transparent', isHovered: 'gray-200', isPressed: 'gray-200'},
  textAlign: 'start',
  cursor: 'default'
});

const quoteAuthor = style({font: 'ui', fontWeight: 'bold', color: 'neutral', overflowWrap: 'anywhere'});

const quoteText = style({font: 'ui', color: 'neutral-subdued', overflowWrap: 'anywhere'});

export function MessageQuote({
  quote,
  onPress
}: {
  quote: ChatQuote;
  /** Goes to the quoted message. Not asked for an "Earlier message". */
  onPress: (targetId: string) => void;
}) {
  const content = quoteContent(quote);
  const {targetId} = quote;
  if (quote.state === 'unavailable' || targetId === undefined) {
    return (
      <div className={quoteBox({})}>
        <VisuallyHidden elementType="span">{`${quoteLabel(quote)}. `}</VisuallyHidden>
        <span aria-hidden="true" className={quoteText}>
          {content}
        </span>
      </div>
    );
  }
  return (
    <AriaButton
      aria-label={quoteLabel(quote)}
      onPress={() => onPress(targetId)}
      className={renderProps => quoteBox(renderProps)}>
      <span className={quoteAuthor}>{quote.authorName}</span>
      <span className={quoteText}>{content}</span>
    </AriaButton>
  );
}

/*
 * A message's reaction chips.
 * - S2 first: a `ToggleButtonGroup` (`selectionMode="single"`, size S) of `ToggleButton`s, as the
 *   plan's Spectrum table says: one reaction per person is single selection, and choosing another
 *   replaces the reader's. "Add reaction" is a quiet `ActionButton` (with its `Tooltip`) in a
 *   `DialogTrigger` opening a `Popover` with posts' `ReactionPicker`.
 * - Tokens: the emoji at 16px from the platform's emoji font; the count is the button's `Text`.
 * - Behaviour: one tab stop for the group (arrow keys between chips), each chip named "Like, 3
 *   people, including you" with its checked state; the reader's own chip takes their reaction
 *   back. Without the right to react, the chips show the counts, disabled.
 */
const reactionsRow = style<{isOwn: boolean}>({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: {default: 'start', isOwn: 'end'},
  gap: 4,
  marginTop: 4
});

const chipEmoji = style({fontSize: '[16px]', lineHeight: '[1]'});

export function ReactionChips({
  message,
  canReact,
  onReact
}: {
  message: ChatMessage;
  canReact: boolean;
  onReact?: (messageId: string, type: ReactionType | null) => void;
}) {
  const [isPickerOpen, setPickerOpen] = useState(false);
  const chips = reactionChips(message.reactions);
  if (chips.length === 0) return null;
  const mine = message.reactions?.viewerReaction ?? null;
  const isEnabled = canReact && onReact !== undefined;
  return (
    <div className={reactionsRow({isOwn: message.isOwn})}>
      <ToggleButtonGroup
        aria-label="Reactions"
        selectionMode="single"
        size="S"
        density="compact"
        isDisabled={!isEnabled}
        selectedKeys={mine ? [mine] : []}
        onSelectionChange={keys => {
          const [chosen] = [...keys];
          onReact?.(message.id, (chosen as ReactionType | undefined) ?? null);
        }}>
        {chips.map(chip => (
          <ToggleButton key={chip.type} id={chip.type} aria-label={reactionChipLabel(chip)}>
            <span aria-hidden="true" className={chipEmoji}>
              {chip.emoji}
            </span>
            <Text>{chip.count.toLocaleString('en-GB')}</Text>
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      {isEnabled && (
        <DialogTrigger isOpen={isPickerOpen} onOpenChange={setPickerOpen}>
          <TooltipTrigger placement="top">
            <ActionButton isQuiet size="S" aria-label="Add reaction">
              <EmojiIcon />
            </ActionButton>
            <Tooltip>Add reaction</Tooltip>
          </TooltipTrigger>
          <Popover aria-label="Choose a reaction" padding="none" hideArrow placement="top">
            <ReactionPicker
              value={mine}
              autoFocus
              onChange={type => {
                setPickerOpen(false);
                onReact?.(message.id, type);
              }}
            />
          </Popover>
        </DialogTrigger>
      )}
    </div>
  );
}

export interface MessageMenuHandlers {
  onReply?: (messageId: string) => void;
  onReact?: (messageId: string, type: ReactionType | null) => void;
  onEdit?: (messageId: string) => void;
  /** Asks "Delete message?" (the thread's dialog). */
  onAskDelete?: (messageId: string) => void;
  onCopyText?: (text: string) => void;
  onShowReactions?: (messageId: string) => void;
  onReport?: (messageId: string) => void;
}

const REACT = 'react';

/** The keys of the items `message`'s menu offers, in order; none means no menu. */
export function menuKeys(
  message: ChatMessage,
  actions: ChatMessageActions | null,
  handlers: MessageMenuHandlers
): string[] {
  const keys: string[] = [];
  const can = actions ?? {canReply: false, canReact: false, canEdit: false, canDelete: false};
  if (can.canReply && handlers.onReply) keys.push('reply');
  if (can.canReact && handlers.onReact) keys.push(REACT);
  if (can.canEdit && handlers.onEdit) keys.push('edit');
  if (can.canDelete && handlers.onAskDelete) keys.push('delete');
  if (message.text.trim() !== '' && handlers.onCopyText) keys.push('copy');
  if ((message.reactions?.total ?? 0) > 0 && handlers.onShowReactions) keys.push('who-reacted');
  if (can.canReport && handlers.onReport) keys.push('report');
  return keys;
}

/*
 * A message's actions.
 * - S2 first: a quiet `ActionMenu` (its button "Actions for the message by Ada Lovelace",
 *   described by the message), with `MenuItem`s, a `SubmenuTrigger` for React (the seven
 *   reactions) and Eltanin's "Report…" in a `MenuSection` of its own at the end.
 * - Behaviour: opened by its button, or by Shift+F10 or the context menu key from anywhere in the
 *   message (ChatThread passes `isOpen`); React Aria's menu keyboard model; focus goes back where
 *   it was when it closes.
 */
export function MessageActionsMenu({
  message,
  keys,
  describedBy,
  isOpen,
  onOpenChange,
  handlers
}: {
  message: ChatMessage;
  keys: readonly string[];
  /** The id of the message's bubble, which describes the menu button. */
  describedBy: string;
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  handlers: MessageMenuHandlers;
}) {
  const {id} = message;
  const current = message.reactions?.viewerReaction ?? null;
  function act(key: Key) {
    switch (key) {
      case 'reply':
        return handlers.onReply?.(id);
      case 'edit':
        return handlers.onEdit?.(id);
      case 'delete':
        return handlers.onAskDelete?.(id);
      case 'copy':
        return handlers.onCopyText?.(message.text);
      case 'who-reacted':
        return handlers.onShowReactions?.(id);
      case 'report':
        return handlers.onReport?.(id);
    }
  }
  const main = keys.filter(key => key !== 'report');
  return (
    <ActionMenu
      isQuiet
      size="S"
      aria-label={
        message.isOwn ? 'Actions for your message' : `Actions for the message by ${message.authorName}`
      }
      aria-describedby={describedBy}
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      onAction={act}>
      {[
        ...main.map(key => menuItem(key)),
        ...(keys.includes('report')
          ? [
              <MenuSection key="report-section" aria-label="Report">
                <MenuItem id="report" textValue="Report">
                  <ReportAbuseIcon />
                  <Text slot="label">Report…</Text>
                </MenuItem>
              </MenuSection>
            ]
          : [])
      ]}
    </ActionMenu>
  );

  function menuItem(key: string) {
    switch (key) {
      case 'reply':
        return (
          <MenuItem key={key} id={key} textValue="Reply">
            <CommentIcon />
            <Text slot="label">Reply</Text>
          </MenuItem>
        );
      case REACT:
        return (
          <SubmenuTrigger key={key}>
            <MenuItem id={key} textValue="React">
              <EmojiIcon />
              <Text slot="label">React</Text>
            </MenuItem>
            <Menu
              aria-label="Reactions"
              onAction={type =>
                handlers.onReact?.(id, type === current ? null : (type as ReactionType))
              }>
              {REACTION_TYPES.map(type => (
                <MenuItem key={type} id={type} textValue={REACTION_LABELS[type]}>
                  <Text slot="label">
                    <span aria-hidden="true">{REACTION_EMOJI[type]}</span> {REACTION_LABELS[type]}
                  </Text>
                  {type === current && <Text slot="description">Your reaction</Text>}
                </MenuItem>
              ))}
            </Menu>
          </SubmenuTrigger>
        );
      case 'edit':
        return (
          <MenuItem key={key} id={key} textValue="Edit">
            <EditIcon />
            <Text slot="label">Edit</Text>
          </MenuItem>
        );
      case 'delete':
        return (
          <MenuItem key={key} id={key} textValue="Delete">
            <DeleteIcon />
            <Text slot="label">Delete…</Text>
          </MenuItem>
        );
      case 'copy':
        return (
          <MenuItem key={key} id={key} textValue="Copy text">
            <CopyIcon />
            <Text slot="label">Copy text</Text>
          </MenuItem>
        );
      default:
        return (
          <MenuItem key={key} id={key} textValue="Who reacted">
            <UserGroupIcon />
            <Text slot="label">Who reacted</Text>
          </MenuItem>
        );
    }
  }
}
