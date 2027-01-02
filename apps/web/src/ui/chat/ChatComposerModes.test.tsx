import {Provider} from '@react-spectrum/s2';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {announce} from '../announce';
import {ChatComposer, type ChatComposerProps} from './ChatComposer';

// Bellatrix, part 5: the composer's reply and edit modes.

vi.mock('../announce', () => ({announce: vi.fn()}));

beforeEach(() => vi.mocked(announce).mockClear());

function renderComposer(props: Partial<ChatComposerProps> = {}) {
  const onSend = vi.fn();
  const user = userEvent.setup();
  const all = (changes: Partial<ChatComposerProps>) => (
    <Provider locale="en-GB">
      <ChatComposer aria-label="Message Design team" onSend={onSend} {...props} {...changes} />
    </Provider>
  );
  const result = render(all({}));
  return {
    user,
    onSend,
    rerender: (changes: Partial<ChatComposerProps>) => result.rerender(all(changes))
  };
}

const field = () =>
  screen.getByRole<HTMLTextAreaElement>('textbox', {name: 'Message Design team'});
const descriptionOf = (element: Element) =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map(id => document.getElementById(id)?.textContent);

const replyingTo = {
  messageId: 'm1',
  authorName: 'Ada Lovelace',
  isOwn: false,
  text: 'See you at 3'
};

describe('replying', () => {
  it('says whose message is answered, with its text, and describes the field with it', () => {
    renderComposer({replyingTo, onCancelReply: vi.fn()});

    expect(screen.getByText('Replying to Ada Lovelace')).toBeDefined();
    expect(screen.getByText('See you at 3')).toBeDefined();
    expect(descriptionOf(field())).toContain('Replying to Ada Lovelace: See you at 3');
  });

  it('puts focus in the field when a reply starts', () => {
    const {rerender} = renderComposer();
    (document.activeElement as HTMLElement | null)?.blur();

    rerender({replyingTo, onCancelReply: vi.fn()});

    expect(document.activeElement).toBe(field());
  });

  it('cancels with "Cancel reply" or Escape', async () => {
    const onCancelReply = vi.fn();
    const {user} = renderComposer({replyingTo, onCancelReply});

    await user.click(screen.getByRole('button', {name: 'Cancel reply'}));
    expect(onCancelReply).toHaveBeenCalledOnce();
    await user.type(field(), 'Sure{Escape}');
    expect(onCancelReply).toHaveBeenCalledTimes(2);
    // What was written stays.
    expect(field().value).toBe('Sure');
  });

  it('sends as usual', async () => {
    const {user, onSend} = renderComposer({replyingTo, onCancelReply: vi.fn()});

    await user.type(field(), 'Sounds good{Enter}');

    expect(onSend).toHaveBeenCalledExactlyOnceWith('Sounds good');
  });
});

describe('editing', () => {
  const editing = {key: 'm2', text: 'Lunch at *noon*?'};

  it('puts the message’s text in the field, says "Editing message", and saves or cancels instead of sending', async () => {
    const onSaveEdit = vi.fn();
    const {user} = renderComposer({
      editing,
      onSaveEdit,
      onCancelEdit: vi.fn(),
      attach: <button type="button">Attach files</button>
    });

    expect(field().value).toBe('Lunch at *noon*?');
    expect(document.activeElement).toBe(field());
    expect(screen.getByText('Editing message')).toBeDefined();
    expect(descriptionOf(field())).toContain('Editing message');
    expect(screen.queryByRole('button', {name: 'Send'})).toBeNull();
    // Editing changes the text only.
    expect(screen.queryByRole('button', {name: 'Attach files'})).toBeNull();

    await user.clear(field());
    await user.type(field(), '  Lunch at one?  {Enter}');
    expect(onSaveEdit).toHaveBeenCalledExactlyOnceWith('Lunch at one?');
    await user.click(screen.getByRole('button', {name: 'Save'}));
    expect(onSaveEdit).toHaveBeenCalledTimes(2);
  });

  it('cancels with Cancel or Escape', async () => {
    const onCancelEdit = vi.fn();
    const {user} = renderComposer({editing, onSaveEdit: vi.fn(), onCancelEdit});

    await user.click(screen.getByRole('button', {name: 'Cancel'}));
    await user.type(field(), '{Escape}');

    expect(onCancelEdit).toHaveBeenCalledTimes(2);
  });

  it('can’t save an empty message, unless it has attachments', async () => {
    const {user, rerender} = renderComposer({editing, onSaveEdit: vi.fn(), onCancelEdit: vi.fn()});

    await user.clear(field());
    expect(screen.getByRole('button', {name: 'Save'})).toHaveProperty('disabled', true);

    rerender({editing: {...editing, allowsEmpty: true}, onSaveEdit: vi.fn(), onCancelEdit: vi.fn()});
    expect(screen.getByRole('button', {name: 'Save'})).toHaveProperty('disabled', false);
  });

  it('shows Save as pending while the edit is saved', () => {
    renderComposer({editing: {...editing, isSaving: true}, onSaveEdit: vi.fn(), onCancelEdit: vi.fn()});

    expect(screen.getByRole('button', {name: /Save/}).getAttribute('aria-disabled')).toBe('true');
  });

  it('gives back what the reader was writing once the edit is over', async () => {
    const {user, rerender} = renderComposer({onSaveEdit: vi.fn(), onCancelEdit: vi.fn()});
    await user.type(field(), 'Half a thought');

    rerender({editing, onSaveEdit: vi.fn(), onCancelEdit: vi.fn()});
    expect(field().value).toBe('Lunch at *noon*?');
    rerender({editing: null, onSaveEdit: vi.fn(), onCancelEdit: vi.fn()});

    expect(field().value).toBe('Half a thought');
  });

  it('says whether the edit changes the message, for asking before it’s lost', async () => {
    const onEditChanged = vi.fn();
    const props = {onSaveEdit: vi.fn(), onCancelEdit: vi.fn(), onEditChanged};
    const {user, rerender} = renderComposer({editing, ...props});

    await user.type(field(), '!');
    expect(onEditChanged).toHaveBeenLastCalledWith(true);
    // Only spaces at the end: saved, that's the same text.
    await user.type(field(), '{Backspace}  ');
    expect(onEditChanged).toHaveBeenLastCalledWith(false);
    await user.type(field(), 'x');
    rerender({editing: null, ...props});
    expect(onEditChanged).toHaveBeenLastCalledWith(false);
  });

  it('edits the reader’s last message with the Up arrow in an empty field', async () => {
    const onEditLast = vi.fn();
    const {user} = renderComposer({onEditLast});

    await user.type(field(), '{ArrowUp}');
    expect(onEditLast).toHaveBeenCalledOnce();
    await user.type(field(), 'Hi{ArrowUp}');
    expect(onEditLast).toHaveBeenCalledOnce();
  });
});

describe('focus once a reply or an edit is over', () => {
  // The bars' buttons go with the mode they end: focus goes back to the field, not the page.

  it('goes to the field after "Cancel reply"', async () => {
    const {user, rerender} = renderComposer({replyingTo, onCancelReply: vi.fn()});
    await user.click(screen.getByRole('button', {name: 'Cancel reply'}));

    rerender({replyingTo: null, onCancelReply: vi.fn()});

    expect(document.activeElement).toBe(field());
  });

  it('goes to the field after Cancel', async () => {
    const editing = {key: 'm2', text: 'Lunch at noon?'};
    const {user, rerender} = renderComposer({editing, onSaveEdit: vi.fn(), onCancelEdit: vi.fn()});
    await user.click(screen.getByRole('button', {name: 'Cancel'}));

    rerender({editing: null, onSaveEdit: vi.fn(), onCancelEdit: vi.fn()});

    expect(document.activeElement).toBe(field());
  });

  it('goes to the field once Save is done', async () => {
    const editing = {key: 'm2', text: 'Lunch at noon?'};
    const props = {onSaveEdit: vi.fn(), onCancelEdit: vi.fn()};
    const {user, rerender} = renderComposer({editing, ...props});
    await user.type(field(), '!');
    await user.click(screen.getByRole('button', {name: 'Save'}));
    rerender({editing: {...editing, isSaving: true}, ...props});

    rerender({editing: null, ...props});

    expect(document.activeElement).toBe(field());
  });

  it('stays where it is when the reader has gone elsewhere', async () => {
    const {rerender} = renderComposer({replyingTo, onCancelReply: vi.fn()});
    const elsewhere = document.createElement('button');
    document.body.append(elsewhere);
    elsewhere.focus();

    rerender({replyingTo: null, onCancelReply: vi.fn()});

    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });
});

// Betelgeuse, part 5: the typing signals around what the reader writes.
describe('typing signals', () => {
  function renderTyping(props: Partial<ChatComposerProps> = {}) {
    const onTyping = vi.fn();
    const onTypingStop = vi.fn();
    const rendered = renderComposer({onTyping, onTypingStop, ...props});
    return {...rendered, onTyping, onTypingStop};
  }

  it('never signals typing for an empty draft, and stops when the field is emptied', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(10_000);
    const {user, onTyping, onTypingStop} = renderTyping();

    await user.type(field(), '   ');
    expect(onTyping).not.toHaveBeenCalled();

    await user.type(field(), 'Hi');
    expect(onTyping).toHaveBeenCalledOnce();

    await user.clear(field());
    expect(onTypingStop).toHaveBeenCalledOnce();

    // Writing again is news at once, within the three seconds.
    await user.type(field(), 'Yo');
    expect(onTyping).toHaveBeenCalledTimes(2);
  });

  it('stops when the message is sent, or when focus leaves the field', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(10_000);
    const {user, onTyping, onTypingStop} = renderTyping();

    await user.type(field(), 'Lunch?{Enter}');
    expect(onTyping).toHaveBeenCalledOnce();
    expect(onTypingStop).toHaveBeenCalledOnce();

    await user.type(field(), 'At noon');
    expect(onTyping).toHaveBeenCalledTimes(2);
    await user.tab();
    expect(onTypingStop).toHaveBeenCalledTimes(2);

    // Leaving again with nothing signalled since says nothing.
    await user.click(field());
    await user.tab();
    expect(onTypingStop).toHaveBeenCalledTimes(2);
  });

  it('doesn’t signal typing while editing a sent message, and stops when an edit starts', async () => {
    const editing = {key: 'm2', text: 'Lunch?'};
    const handlers = {onSaveEdit: vi.fn(), onCancelEdit: vi.fn()};
    const {user, rerender, onTyping, onTypingStop} = renderTyping(handlers);

    await user.type(field(), 'A draft');
    expect(onTyping).toHaveBeenCalledOnce();

    rerender({editing, ...handlers});
    expect(onTypingStop).toHaveBeenCalledOnce();
    await user.type(field(), ' At noon?');
    expect(onTyping).toHaveBeenCalledOnce();
  });
});
