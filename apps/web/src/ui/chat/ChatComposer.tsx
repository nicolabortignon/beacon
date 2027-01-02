import {Button} from '@react-spectrum/s2';
import SendIcon from '@react-spectrum/s2/icons/Send';
import {baseColor, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {metaFont} from '../meta' with {type: 'macro'};
import {
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState
} from 'react';
import {TextArea, TextField} from 'react-aria-components';
import {announce} from '../announce';
import {
  charactersLeftText,
  composerKeyAction,
  pastedFiles,
  shouldSignalTyping
} from './chatModel';
import {useMediaQuery} from '../useMediaQuery';

export interface ChatComposerProps {
  /** Names the field, e.g. "Message Design team". */
  'aria-label': string;
  /** Called with the text, trimmed, when the reader sends it: `''` with only attachments. */
  onSend: (text: string) => void;
  /** Called at most once every three seconds while the text changes, for typing indicators. */
  onTyping?: () => void;
  /** The most characters a message may have; the count shows in the last tenth. */
  maxLength?: number;
  isDisabled?: boolean;
  /** Said under the disabled field, e.g. "You can't reply to this conversation." */
  disabledReason?: string;
  /** The field itself: where focus comes back to, say once the last attachment is removed. */
  ref?: Ref<HTMLTextAreaElement>;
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
 *   S2 `FileTrigger` with a quiet `ActionButton`, and `AttachmentTray`).
 * - Tokens: S2 field colours (`gray-25` fill, `gray-300` border, `gray-900` when focused,
 *   `disabled`), `lg` radius, `body` font, `focus-ring`; helper text in Geist Mono 12/16,
 *   `neutral-subdued`.
 * - Behaviour: a labelled multi-line text field; Enter sends and Shift+Enter adds a line (Enter
 *   adds a line on a touch screen); the count in the last tenth, a disabled field's reason and why
 *   a message must wait (files uploading) are tied to the field with aria-describedby, and Enter
 *   says the wait again through the shared announcer; Send keeps focus in the field. Pasting files
 *   with no text attaches them. Keyboard order: the tray, the attach button, the field, Send.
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
  maxLength,
  isDisabled = false,
  disabledReason,
  ref,
  attach,
  tray,
  hasAttachments = false,
  sendBlockedReason,
  onPasteFiles
}: ChatComposerProps) {
  const [text, setText] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => area.current as HTMLTextAreaElement, []);
  const lastTypingSignal = useRef<number | null>(null);
  // A finger (a phone or tablet): Enter adds a line there. Without matchMedia (jsdom), a mouse.
  const isCoarsePointer = useMediaQuery('(pointer: coarse)', false);
  const countId = useId();
  const reasonId = useId();
  const waitId = useId();

  const hasContent = text.trim() !== '' || hasAttachments;
  const wait = isDisabled ? undefined : sendBlockedReason;
  const canSend = !isDisabled && !wait && hasContent;
  const charactersLeft = charactersLeftText(text.length, maxLength);
  const reason = isDisabled ? disabledReason : undefined;
  const describedBy = [charactersLeft && countId, reason && reasonId, wait && waitId]
    .filter(Boolean)
    .join(' ');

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
    onSend(text.trim());
    setText('');
    area.current?.focus();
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
      isComposing: event.nativeEvent.isComposing || event.keyCode === 229
    };
    if (composerKeyAction(press, isCoarsePointer) !== 'send') return;
    event.preventDefault();
    send();
  }

  return (
    <div className={composer}>
      {tray && <div className={trayArea}>{tray}</div>}
      <div className={row}>
        {attach && <div className={attachSlot}>{attach}</div>}
        <TextField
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
            className={renderProps => textArea(renderProps)}
          />
        </TextField>
        <Button
          variant="accent"
          size="L"
          aria-label="Send"
          isDisabled={!canSend}
          onPress={send}>
          <SendIcon />
        </Button>
      </div>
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
