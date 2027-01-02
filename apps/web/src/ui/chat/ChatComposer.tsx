import {ActionButton, Button, ButtonGroup, Tooltip, TooltipTrigger} from '@react-spectrum/s2';
import CloseIcon from '@react-spectrum/s2/icons/Close';
import SendIcon from '@react-spectrum/s2/icons/Send';
import {baseColor, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {metaFont} from '../meta' with {type: 'macro'};
import {
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState
} from 'react';
import {TextArea, TextField, VisuallyHidden} from 'react-aria-components';
import {announce} from '../announce';
import {
  charactersLeftText,
  composerKeyAction,
  pastedFiles,
  replyingToText,
  shouldSignalTyping
} from './chatModel';
import {useMediaQuery} from '../useMediaQuery';

export interface ChatComposerProps {
  /** Names the field, e.g. "Message Design team". */
  'aria-label': string;
  /** Called with the text, trimmed, when the reader sends it: `''` with only attachments. */
  onSend: (text: string) => void;
  /**
   * Called at most once every three seconds while the reader writes a message, for typing
   * indicators: never for an empty (or blank) field, nor while editing a sent message.
   */
  onTyping?: () => void;
  /**
   * Called when the reader stops, after `onTyping`: the field emptied, the message sent, focus
   * leaving the field, or an edit starting. Typing again after it signals at once.
   */
  onTypingStop?: () => void;
  /** The most characters a message may have; the count shows in the last tenth. */
  maxLength?: number;
  isDisabled?: boolean;
  /** Said under the disabled field, e.g. "You can't reply to this conversation." */
  disabledReason?: string;
  /** The field itself: where focus comes back to, say once the last attachment is removed. */
  ref?: Ref<HTMLTextAreaElement>;
  /** The field's id, for a link to it (the thread's "Skip to message box"). */
  id?: string;
  /** The attach button, before the field (Atria gives posts' file picker). */
  attach?: ReactNode;
  /** What's attached, above the field (Atria gives posts' attachment tray). */
  tray?: ReactNode;
  /** Something is attached: Send goes without text, as `onSend('')`. */
  hasAttachments?: boolean;
  /**
   * Why the message can't go yet (files still uploading, or some that failed): Send is off, the
   * reason is said under the field, and Enter says it again.
   */
  sendBlockedReason?: string;
  /** Files pasted into the field (a screenshot), when the clipboard has no text with them. */
  onPasteFiles?: (files: File[]) => void;
  /**
   * The message being answered: a bar above the field says "Replying to Ada Lovelace" with its
   * text, and "Cancel reply" (or Escape) calls `onCancelReply`. Focus goes to the field when a
   * reply starts.
   */
  replyingTo?: ChatComposerReply | null;
  onCancelReply?: () => void;
  /**
   * The reader's message being edited: the field holds its text, "Editing message" above it, and
   * Save and Cancel take Send's place (Enter saves, Escape cancels); attaching is off. What the
   * reader was writing comes back when the edit is over.
   */
  editing?: ChatComposerEdit | null;
  /** Called with the edited text, trimmed. The edit is over once `editing` goes. */
  onSaveEdit?: (text: string) => void;
  onCancelEdit?: () => void;
  /**
   * Called as the edit's text comes to differ from the message's, or no longer does (and with
   * false once the edit is over): whether leaving would lose something, for asking first.
   */
  onEditChanged?: (isChanged: boolean) => void;
  /** The Up arrow in an empty field: edit the reader's last message, if they may. */
  onEditLast?: () => void;
}

/** What the composer's reply bar shows. */
export interface ChatComposerReply {
  messageId: string;
  authorName: string;
  /** The reader's own message: "Replying to yourself". */
  isOwn: boolean;
  /** What the message says (its plain text, or what its attachments come to). */
  text: string;
}

/** A message being edited in the composer. */
export interface ChatComposerEdit {
  /** The message's id: a new one starts editing afresh. */
  key: string;
  /** Its text as written (Beacon Markdown). */
  text: string;
  /** It has attachments, so its text may go. */
  allowsEmpty?: boolean;
  /** The edit is on its way: Save shows progress. */
  isSaving?: boolean;
}

const composer = style({display: 'flex', flexDirection: 'column', gap: 4});

// The Send button stays level with the field's last line as the field grows.
const row = style({display: 'flex', alignItems: 'end', gap: 8});

const field = style({display: 'flex', flexGrow: 1, minWidth: 0});

// The attach button, centred on the field's first line: as tall as the large Send button.
const attachSlot = style({display: 'flex', alignItems: 'center', flexShrink: 0, height: 40});

// What's attached: the page fills the window, so ten files' tiles on a phone would push the
// thread and the field out of it. Past a third of the window's height, the tray scrolls. An empty
// tray (nothing attached) takes no room, not even the gap.
const trayArea = style({
  display: {default: 'block', ':empty': 'none'},
  maxHeight: '[33dvh]',
  overflowY: 'auto',
  flexShrink: 0
});

// Like an S2 field, one line as tall as the large Send button beside it. It grows with its text
// to six lines, then scrolls: six lines, plus 2 × 6px padding and 2 × 2px border.
const textArea = style({
  flexGrow: 1,
  minWidth: 0,
  boxSizing: 'border-box',
  margin: 0,
  paddingX: 12,
  paddingY: '[6px]',
  maxHeight: '[calc(6lh + 16px)]',
  overflowY: 'auto',
  resize: 'none',
  font: 'body',
  borderWidth: 2,
  borderStyle: 'solid',
  borderRadius: 'lg',
  borderColor: {
    default: baseColor('gray-300'),
    forcedColors: 'ButtonBorder',
    isFocused: {default: 'gray-900', forcedColors: 'Highlight'},
    isDisabled: {default: 'disabled', forcedColors: 'GrayText'}
  },
  backgroundColor: {default: 'gray-25', forcedColors: 'Field'},
  color: {
    default: 'neutral',
    forcedColors: 'ButtonText',
    isDisabled: {default: 'disabled', forcedColors: 'GrayText'},
    '::placeholder': {default: 'gray-600', forcedColors: 'GrayText'}
  },
  outlineStyle: {default: 'none', isFocusVisible: 'solid'},
  outlineWidth: 2,
  outlineOffset: 2,
  outlineColor: {default: 'focus-ring', forcedColors: 'Highlight'}
});

// The reply and edit bars above the field: a rule at their start, as the quote in a bubble has.
const modeBar = style({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  minWidth: 0,
  paddingStart: 12,
  borderWidth: 0,
  borderStartWidth: 2,
  borderStyle: 'solid',
  borderColor: {default: 'gray-500', forcedColors: 'ButtonText'}
});

const modeText = style({display: 'flex', flexDirection: 'column', flexGrow: 1, minWidth: 0});

const modeTitle = style({font: 'ui', fontWeight: 'bold', color: 'neutral'});

const modeExcerpt = style({font: 'ui', color: 'neutral-subdued', truncate: true});

const editActions = style({display: 'flex', justifyContent: 'end'});

// Helper text: Geist Mono at a fixed 12px.
const helper = style({
  margin: 0,
  ...metaFont(),
  color: 'neutral-subdued'
});

/*
 * The chat composer.
 * - S2 gap (S2 1.9.0): S2's `TextArea` grows with its text without limit (it sets its height from
 *   its scroll height, and `styles` can't cap the inner field), so a long message would push the
 *   thread off a page that fills the window. This keeps S2's field look on a React Aria
 *   `TextField`/`TextArea` that stops growing at six lines and then scrolls.
 * - Composes: React Aria `TextField` and `TextArea`; S2 `Button` (accent, size L) with the S2
 *   `Send` icon; the attach button and the tray it's given (in Atria, posts' `AttachButton`, an
 *   S2 `FileTrigger` with a quiet `ActionButton`, and `AttachmentTray`). Replying: a bar with
 *   "Replying to Ada Lovelace" and the text, and a quiet `ActionButton` with the S2 `Close` icon
 *   and a `Tooltip` ("Cancel reply"; S2's `CloseButton` is always named "Dismiss", so it can't
 *   say what it cancels). Editing: "Editing message", and a `ButtonGroup` of "Cancel"
 *   (secondary) and "Save" (accent, `isPending` while saving) in Send's place.
 * - Tokens: S2 field colours (`gray-25` fill, `gray-300` border, `gray-900` when focused,
 *   `disabled`), `lg` radius, `body` font, `focus-ring`; helper text in Geist Mono 12/16,
 *   `neutral-subdued`.
 * - Behaviour: a labelled multi-line text field; Enter sends and Shift+Enter adds a line (Enter
 *   adds a line on a touch screen); the count in the last tenth, a disabled field's reason and why
 *   a message must wait (files uploading) are tied to the field with aria-describedby, and Enter
 *   says the wait again through the shared announcer; Send keeps focus in the field. Pasting files
 *   with no text attaches them. Keyboard order: the tray, the attach button, the field, Send. A
 *   reply or an edit starting puts focus in the field, which its bar describes; Escape cancels
 *   it; ending it with its bar's buttons ("Cancel reply", Cancel, Save) puts focus back in the
 *   field; the Up arrow in an empty field edits the reader's last message (`onEditLast`).
 *   Typing signals (`onTyping`, at most every three seconds, and `onTypingStop`) follow what the
 *   reader writes: never for a blank field or an edit, stopped by emptying it, sending, leaving
 *   the field or starting an edit.
 * - Exit: an S2 `TextArea` with a maximum height (or `maxRows`).
 */

/**
 * Writing a chat message: a field that grows to about six lines, and Send, the view's one
 * accent button, with an attach button before the field and what's attached above it when given.
 * Enter sends and Shift+Enter adds a line; on a touch screen Enter adds a line and only Send
 * sends. Sending hands over the trimmed text (which may be empty once something is attached),
 * empties the field and keeps focus in it. Plain props: the composer knows nothing of the API.
 */
export function ChatComposer({
  'aria-label': label,
  onSend,
  onTyping,
  onTypingStop,
  maxLength,
  isDisabled = false,
  disabledReason,
  ref,
  id,
  attach,
  tray,
  hasAttachments = false,
  sendBlockedReason,
  onPasteFiles,
  replyingTo,
  onCancelReply,
  editing,
  onSaveEdit,
  onCancelEdit,
  onEditChanged,
  onEditLast
}: ChatComposerProps) {
  const [text, setText] = useState('');
  // What the reader was writing before an edit, to give back after it; null while not editing.
  const [draft, setDraft] = useState<string | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const isEditing = editing != null;
  // An edit starting or ending swaps the field's text (while rendering, so it never shows the
  // wrong text): the message's in, the reader's draft back out.
  if ((editing?.key ?? null) !== editingKey) {
    setEditingKey(editing?.key ?? null);
    if (editing) {
      if (draft === null) setDraft(text);
      setText(editing.text);
    } else {
      setText(draft ?? '');
      setDraft(null);
    }
  }
  const area = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => area.current as HTMLTextAreaElement, []);
  // When typing was last signalled; null while it isn't (nothing since the last stop).
  const lastTypingSignal = useRef<number | null>(null);
  // A finger (a phone or tablet): Enter adds a line there. Without matchMedia (jsdom), a mouse.
  const isCoarsePointer = useMediaQuery('(pointer: coarse)', false);
  const countId = useId();
  const reasonId = useId();
  const waitId = useId();
  const modeId = useId();

  const isReplying = !isEditing && replyingTo != null;
  const hasContent = isEditing
    ? text.trim() !== '' || Boolean(editing.allowsEmpty)
    : text.trim() !== '' || hasAttachments;
  const wait = isDisabled || isEditing ? undefined : sendBlockedReason;
  const canSend = !isDisabled && !wait && hasContent && !(isEditing && editing.isSaving);
  const charactersLeft = charactersLeftText(text.length, maxLength);
  const reason = isDisabled ? disabledReason : undefined;
  const describedBy = [
    (isEditing || isReplying) && modeId,
    charactersLeft && countId,
    reason && reasonId,
    wait && waitId
  ]
    .filter(Boolean)
    .join(' ');

  // A reply or an edit starting takes the reader to the field, with the caret at the end. One
  // ending with its bar's own button ("Cancel reply", Cancel, or Save once saved) takes that
  // button away, so focus goes back to the field too, rather than to the page; a reader who has
  // gone elsewhere meanwhile stays there.
  const modeKey = isEditing ? `edit:${editing.key}` : isReplying ? `reply:${replyingTo.messageId}` : null;
  const root = useRef<HTMLDivElement>(null);
  const hadMode = useRef(false);
  useEffect(() => {
    const element = area.current;
    if (!element) return;
    if (modeKey === null) {
      if (!hadMode.current) return;
      hadMode.current = false;
      const active = document.activeElement;
      const isLost = active === null || active === document.body;
      if (!isLost && !root.current?.contains(active)) return;
    } else hadMode.current = true;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, [modeKey]);

  // Editing a sent message isn't writing a new one: an edit starting stops the typing signals.
  useEffect(() => {
    if (isEditing) stopTyping();
    // Only as an edit starts.
  }, [isEditing]);

  // Whether the edit would lose something: its text, trimmed as it's saved, isn't the message's.
  const isEditChanged = isEditing && text.trim() !== editing.text.trim();
  useEffect(() => {
    onEditChanged?.(isEditChanged);
    // Told when it changes, not when the callback does.
  }, [isEditChanged]);

  // Fits the field to its text; its maximum height takes over from six lines.
  useLayoutEffect(() => {
    const element = area.current;
    if (!element) return;
    element.style.height = 'auto';
    if (element.scrollHeight === 0) return;
    const border = element.offsetHeight - element.clientHeight;
    element.style.height = `${element.scrollHeight + border}px`;
  }, [text]);

  function send() {
    if (!canSend) {
      // Enter with something to send, while it has to wait: say why nothing happened.
      if (wait && hasContent) announce(wait);
      return;
    }
    if (isEditing) {
      onSaveEdit?.(text.trim());
      return;
    }
    onSend(text.trim());
    setText('');
    stopTyping();
    area.current?.focus();
  }

  function stopTyping() {
    if (lastTypingSignal.current === null) return;
    lastTypingSignal.current = null;
    onTypingStop?.();
  }

  function cancel() {
    if (isEditing) onCancelEdit?.();
    else if (isReplying) onCancelReply?.();
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (!onPasteFiles || isDisabled) return;
    const files = pastedFiles(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    onPasteFiles(files);
  }

  function edit(value: string) {
    setText(value);
    if (isEditing) return;
    if (value.trim() === '') {
      stopTyping();
      return;
    }
    const now = Date.now();
    if (onTyping && shouldSignalTyping(lastTypingSignal.current, now)) {
      lastTypingSignal.current = now;
      onTyping();
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    const press = {
      key: event.key,
      shiftKey: event.shiftKey,
      // Safari ends a composition with a keydown that no longer says so, but has this code.
      isComposing: event.nativeEvent.isComposing || event.keyCode === 229,
      isEmpty: text === '' && !hasAttachments && !isEditing
    };
    const action = composerKeyAction(press, isCoarsePointer);
    if (action === 'send') {
      event.preventDefault();
      send();
    } else if (action === 'cancel' && (isEditing || isReplying)) {
      event.preventDefault();
      cancel();
    } else if (action === 'edit-last' && onEditLast) {
      event.preventDefault();
      onEditLast();
    }
  }

  return (
    <div ref={root} className={composer}>
      {isEditing && (
        <div className={modeBar}>
          <p id={modeId} className={`${modeText} ${modeTitle}`}>
            Editing message
          </p>
        </div>
      )}
      {isReplying && (
        <div className={modeBar}>
          <p id={modeId} className={modeText}>
            <span className={modeTitle}>{replyingToText(replyingTo)}</span>
            <VisuallyHidden elementType="span">: </VisuallyHidden>
            <span className={modeExcerpt}>{replyingTo.text}</span>
          </p>
          <TooltipTrigger placement="top">
            <ActionButton isQuiet size="S" aria-label="Cancel reply" onPress={onCancelReply}>
              <CloseIcon />
            </ActionButton>
            <Tooltip>Cancel reply</Tooltip>
          </TooltipTrigger>
        </div>
      )}
      {tray && !isEditing && <div className={trayArea}>{tray}</div>}
      <div className={row}>
        {attach && !isEditing && <div className={attachSlot}>{attach}</div>}
        <TextField
          id={id}
          aria-label={label}
          aria-describedby={describedBy || undefined}
          value={text}
          onChange={edit}
          maxLength={maxLength}
          isDisabled={isDisabled}
          className={field}>
          <TextArea
            ref={area}
            rows={1}
            placeholder="Write a message"
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onBlur={stopTyping}
            className={renderProps => textArea(renderProps)}
          />
        </TextField>
        {!isEditing && (
          <Button
            variant="accent"
            size="L"
            aria-label="Send"
            isDisabled={!canSend}
            onPress={send}>
            <SendIcon />
          </Button>
        )}
      </div>
      {isEditing && (
        <div className={editActions}>
          <ButtonGroup>
            <Button variant="secondary" onPress={onCancelEdit}>
              Cancel
            </Button>
            <Button
              variant="accent"
              isPending={editing.isSaving}
              isDisabled={!hasContent || isDisabled}
              onPress={send}>
              Save
            </Button>
          </ButtonGroup>
        </div>
      )}
      {charactersLeft && (
        <p id={countId} className={helper}>
          {charactersLeft}
        </p>
      )}
      {reason && (
        <p id={reasonId} className={helper}>
          {reason}
        </p>
      )}
      {wait && (
        <p id={waitId} className={helper}>
          {wait}
        </p>
      )}
    </div>
  );
}
