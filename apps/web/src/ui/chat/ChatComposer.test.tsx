import {Provider} from '@react-spectrum/s2';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';
import {ChatComposer, type ChatComposerProps} from './ChatComposer';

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

  it('can be disabled, saying why', () => {
    renderComposer({isDisabled: true, disabledReason: 'You can’t reply to this conversation.'});

    expect(field().disabled).toBe(true);
    expect(sendButton().disabled).toBe(true);
    expect(screen.getByText('You can’t reply to this conversation.')).toBeDefined();
    expect(descriptionOf(field())).toEqual(['You can’t reply to this conversation.']);
  });
});
