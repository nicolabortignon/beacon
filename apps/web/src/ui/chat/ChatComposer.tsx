import {Button} from '@react-spectrum/s2';
import SendIcon from '@react-spectrum/s2/icons/Send';
import {baseColor, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {type KeyboardEvent, useId, useLayoutEffect, useRef, useState} from 'react';
import {TextArea, TextField} from 'react-aria-components';
import {charactersLeftText, composerKeyAction, shouldSignalTyping} from './chatModel';
import {useCoarsePointer} from './hooks';

export interface ChatComposerProps {
  /** Names the field, e.g. "Message Design team". */
  'aria-label': string;
  /** Called with the text, trimmed, when the reader sends it. */
  onSend: (text: string) => void;
  /** Called at most once every three seconds while the text changes, for typing indicators. */
  onTyping?: () => void;
  /** The most characters a message may have; the count shows in the last tenth. */
  maxLength?: number;
  isDisabled?: boolean;
  /** Said under the disabled field, e.g. "You can't reply to this conversation." */
  disabledReason?: string;
}

const composer = style({display: 'flex', flexDirection: 'column', gap: 4});

// The Send button stays level with the field's last line as the field grows.
const row = style({display: 'flex', alignItems: 'end', gap: 8});

const field = style({display: 'flex', flexGrow: 1, minWidth: 0});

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
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: 'neutral-subdued'
});

/**
 * Writing a chat message: a field that grows to about six lines, and Send, the view's one
 * accent button. Enter sends and Shift+Enter adds a line; on a touch screen Enter adds a line and
 * only Send sends. Sending hands over the trimmed text, empties the field and keeps focus in it.
 * Plain props: the composer knows nothing of the API.
 */
export function ChatComposer({
  'aria-label': label,
  onSend,
  onTyping,
  maxLength,
  isDisabled = false,
  disabledReason
}: ChatComposerProps) {
  const [text, setText] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);
  const lastTypingSignal = useRef<number | null>(null);
  const isCoarsePointer = useCoarsePointer();
  const countId = useId();
  const reasonId = useId();

  const canSend = !isDisabled && text.trim() !== '';
  const charactersLeft = charactersLeftText(text.length, maxLength);
  const reason = isDisabled ? disabledReason : undefined;
  const describedBy = [charactersLeft && countId, reason && reasonId].filter(Boolean).join(' ');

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
    if (!canSend) return;
    onSend(text.trim());
    setText('');
    area.current?.focus();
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
      <div className={row}>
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
    </div>
  );
}
