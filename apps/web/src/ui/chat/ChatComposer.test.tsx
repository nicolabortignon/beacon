import {Provider} from '@react-spectrum/s2';
import {fireEvent, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {createRef} from 'react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {announce} from '../announce';
import {ChatComposer, type ChatComposerProps} from './ChatComposer';

// What it says is the announcer's business (see announce.test.ts); here, only that it asks.
vi.mock('../announce', () => ({announce: vi.fn()}));

beforeEach(() => vi.mocked(announce).mockClear());

function renderComposer(props: Partial<ChatComposerProps> = {}) {
  const onSend = vi.fn();
  const user = userEvent.setup();
  render(
    <Provider locale="en-GB">
      <ChatComposer aria-label="Message Design team" onSend={onSend} {...props} />
    </Provider>
  );
  return {user, onSend};
}

const field = () =>
  screen.getByRole<HTMLTextAreaElement>('textbox', {name: 'Message Design team'});
const sendButton = () => screen.getByRole<HTMLButtonElement>('button', {name: 'Send'});
const descriptionOf = (element: Element) =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map(id => document.getElementById(id)?.textContent);

/** A touch screen, where `(pointer: coarse)` matches. */
function stubTouchScreen() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)',
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    // S2 listens the older way.
    addListener: () => {},
    removeListener: () => {}
  }));
}

describe('ChatComposer', () => {
  it('is a multi-line field named by its label, with a placeholder', () => {
    renderComposer();

    expect(field().tagName).toBe('TEXTAREA');
    expect(field().placeholder).toBe('Write a message');
  });

  it('sends the trimmed text on Enter, then empties the field and keeps focus in it', async () => {
    const {user, onSend} = renderComposer();

    await user.type(field(), '  Lunch at noon?  {Enter}');

    expect(onSend).toHaveBeenCalledExactlyOnceWith('Lunch at noon?');
    expect(field().value).toBe('');
    expect(document.activeElement).toBe(field());
  });

  it('adds a new line on Shift+Enter', async () => {
    const {user, onSend} = renderComposer();

    await user.type(field(), 'One{Shift>}{Enter}{/Shift}Two');

    expect(field().value).toBe('One\nTwo');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('keeps Send disabled, and Enter from sending, while there is only whitespace', async () => {
    const {user, onSend} = renderComposer();
    expect(sendButton().disabled).toBe(true);

    await user.type(field(), '   {Enter}');
    expect(sendButton().disabled).toBe(true);
    expect(onSend).not.toHaveBeenCalled();

    await user.type(field(), 'a');
    expect(sendButton().disabled).toBe(false);
  });

  it('sends with the Send button, and focus goes back to the field', async () => {
    const {user, onSend} = renderComposer();
    await user.type(field(), 'Line one{Shift>}{Enter}{/Shift}Line two');

    await user.click(sendButton());

    expect(onSend).toHaveBeenCalledExactlyOnceWith('Line one\nLine two');
    expect(field().value).toBe('');
    expect(document.activeElement).toBe(field());
  });

  it('adds a new line on Enter on a touch screen, where only the button sends', async () => {
    stubTouchScreen();
    const {user, onSend} = renderComposer();

    await user.type(field(), 'One{Enter}Two');

    expect(field().value).toBe('One\nTwo');
    expect(onSend).not.toHaveBeenCalled();
    await user.click(sendButton());
    expect(onSend).toHaveBeenCalledExactlyOnceWith('One\nTwo');
  });

  it('signals typing at most once every three seconds while the text changes', async () => {
    const onTyping = vi.fn();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    const {user} = renderComposer({onTyping});

    await user.type(field(), 'Hel');
    expect(onTyping).toHaveBeenCalledOnce();

    clock.mockReturnValue(12_999);
    await user.type(field(), 'l');
    expect(onTyping).toHaveBeenCalledOnce();

    clock.mockReturnValue(13_000);
    await user.type(field(), 'o');
    expect(onTyping).toHaveBeenCalledTimes(2);

    // Sending empties the field, which isn't typing.
    clock.mockReturnValue(20_000);
    await user.keyboard('{Enter}');
    expect(onTyping).toHaveBeenCalledTimes(2);
  });

  it('counts the characters left near the limit, and describes the field with it', async () => {
    const {user} = renderComposer({maxLength: 20});
    expect(field().maxLength).toBe(20);

    await user.type(field(), 'a'.repeat(17));
    expect(screen.queryByText(/characters? left/)).toBeNull();

    await user.type(field(), 'a');
    expect(screen.getByText('2 characters left')).toBeDefined();
    expect(descriptionOf(field())).toEqual(['2 characters left']);
  });

  it('puts the attach button before the field, and what’s attached above it', () => {
    renderComposer({
      attach: <button type="button">Attach images or files</button>,
      tray: <ul aria-label="Attachments" />
    });

    const attach = screen.getByRole('button', {name: 'Attach images or files'});
    const tray = screen.getByRole('list', {name: 'Attachments'});
    const follows = (a: Element, b: Element) =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(follows(tray, attach)).toBe(true);
    expect(follows(attach, field())).toBe(true);
    expect(follows(field(), sendButton())).toBe(true);
  });

  it('sends with no text once something is attached', async () => {
    const {user, onSend} = renderComposer({hasAttachments: true});
    expect(sendButton().disabled).toBe(false);

    await user.type(field(), '   {Enter}');

    expect(onSend).toHaveBeenCalledExactlyOnceWith('');
    expect(field().value).toBe('');
  });

  it('holds Send back while files upload, saying why, and says it again on Enter', async () => {
    const reason = 'You can send once your files have uploaded.';
    const {user, onSend} = renderComposer({hasAttachments: true, sendBlockedReason: reason});

    await user.type(field(), 'The plans{Enter}');

    expect(sendButton().disabled).toBe(true);
    expect(onSend).not.toHaveBeenCalled();
    expect(field().value).toBe('The plans');
    expect(screen.getByText(reason)).toBeDefined();
    expect(descriptionOf(field())).toEqual([reason]);
    expect(announce).toHaveBeenCalledExactlyOnceWith(reason);
  });

  it('takes pasted files, unless the clipboard has text too', () => {
    const onPasteFiles = vi.fn();
    renderComposer({onPasteFiles});
    const screenshot = new File(['png'], 'screenshot.png', {type: 'image/png'});
    const clipboard = (text: string) => ({
      files: [screenshot],
      types: text ? ['Files', 'text/plain'] : ['Files'],
      getData: (type: string) => (type === 'text/plain' ? text : '')
    });

    expect(fireEvent.paste(field(), {clipboardData: clipboard('')})).toBe(false);
    expect(onPasteFiles).toHaveBeenCalledExactlyOnceWith([screenshot]);

    // Office apps copy a picture of the text along with it: the text is what was meant.
    expect(fireEvent.paste(field(), {clipboardData: clipboard('Q3 numbers')})).toBe(true);
    expect(onPasteFiles).toHaveBeenCalledOnce();
  });

  it('gives its field to a ref, for focus to come back to', () => {
    const ref = createRef<HTMLTextAreaElement>();
    renderComposer({ref});

    expect(ref.current).toBe(field());
  });

  it('can be disabled, saying why', () => {
    renderComposer({isDisabled: true, disabledReason: 'You can’t reply to this conversation.'});

    expect(field().disabled).toBe(true);
    expect(sendButton().disabled).toBe(true);
    expect(screen.getByText('You can’t reply to this conversation.')).toBeDefined();
    expect(descriptionOf(field())).toEqual(['You can’t reply to this conversation.']);
  });
});
