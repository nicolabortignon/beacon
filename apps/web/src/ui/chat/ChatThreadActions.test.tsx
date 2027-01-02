import {Provider} from '@react-spectrum/s2';
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ReactNode} from 'react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {announce} from '../announce';
import type {ChatMessage, ChatMessageActions} from './chatModel';
import {ChatThread, type ChatThreadProps} from './ChatThread';

// Bellatrix, part 5: reactions, replies, edit and delete on the thread.

vi.mock('../announce', () => ({announce: vi.fn()}));

const at = (day: number, hour: number, minute: number) =>
  new Date(2027, 0, day, hour, minute).toISOString();
const now = new Date(2027, 0, 8, 12, 0).getTime();

function ada(id: string, minute: number, text: string, fields: Partial<ChatMessage> = {}) {
  return {
    id,
    authorId: 'ada',
    authorName: 'Ada Lovelace',
    text,
    sentAt: at(8, 9, minute),
    isOwn: false,
    ...fields
  } satisfies ChatMessage;
}
function mine(id: string, minute: number, text: string, fields: Partial<ChatMessage> = {}) {
  return {
    id,
    authorId: 'me',
    authorName: 'Maya Lindqvist',
    text,
    sentAt: at(8, 9, minute),
    isOwn: true,
    status: 'sent',
    ...fields
  } satisfies ChatMessage;
}

const everything: ChatMessageActions = {
  canReply: true,
  canReact: true,
  canEdit: true,
  canDelete: true
};
const nothing: ChatMessageActions = {
  canReply: false,
  canReact: false,
  canEdit: false,
  canDelete: false
};

function S2({children}: {children: ReactNode}) {
  return <Provider locale="en-GB">{children}</Provider>;
}

function renderThread(props: Partial<ChatThreadProps> = {}) {
  const user = userEvent.setup();
  const all: ChatThreadProps = {
    'aria-label': 'Messages with Ada Lovelace',
    messages: [ada('m1', 0, 'Lunch?'), mine('m2', 2, 'Yes')],
    now,
    ...props
  };
  const result = render(<ChatThread {...all} />, {wrapper: S2});
  return {
    user,
    ...result,
    rerender: (changes: Partial<ChatThreadProps>) =>
      result.rerender(<ChatThread {...all} {...changes} />)
  };
}

const items = () => screen.getAllByRole('listitem');

/** The text a screen reader reads in `element`: hidden parts and buttons left out. */
function spoken(element: Element): string {
  let text = '';
  for (const node of element.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? '';
    else if (
      node instanceof Element &&
      node.getAttribute('aria-hidden') !== 'true' &&
      node.tagName !== 'BUTTON' &&
      node.getAttribute('role') !== 'radiogroup'
    ) {
      text += spoken(node);
    }
  }
  return text;
}

const summary = (fields: Partial<NonNullable<ChatMessage['reactions']>> = {}) => ({
  counts: {like: 3, love: 0, celebrate: 1, thanks: 0, insightful: 0, funny: 0, sad: 0},
  total: 4,
  viewerReaction: 'like' as const,
  ...fields
});

beforeEach(() => {
  vi.mocked(announce).mockClear();
});

describe('edited and deleted messages', () => {
  it('marks an edited message "Edited" and says so after its time', () => {
    renderThread({messages: [ada('m1', 0, 'Lunch at 1?', {editedAt: at(8, 9, 4)})]});

    expect(spoken(items()[0]!).trim()).toBe('Ada Lovelace, 09:00, edited: Lunch at 1?');
    const mark = within(items()[0]!).getByText('Edited');
    expect(mark.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it('says "You deleted this message" in place of the reader’s own, with no actions', () => {
    renderThread({
      messages: [mine('m1', 0, '', {deletedAt: at(8, 9, 3)})],
      actionsFor: () => everything,
      onReply: vi.fn()
    });

    expect(spoken(items()[0]!).trim()).toBe('You, 09:00: You deleted this message');
    expect(within(items()[0]!).queryByRole('button')).toBeNull();
  });
});

describe('quotes', () => {
  const quoted = ada('m1', 0, 'See you at 3');

  it('quotes what a reply answers at the top of its bubble, which goes to it', async () => {
    const {user} = renderThread({
      messages: [
        quoted,
        mine('m2', 2, 'Sounds good', {
          quote: {state: 'visible', targetId: 'm1', authorName: 'Ada Lovelace', text: 'See you at 3'}
        })
      ]
    });
    const reply = items()[1]!;

    const quote = within(reply).getByRole('button', {name: 'Replying to Ada Lovelace: See you at 3'});
    expect(within(quote).getByText('Ada Lovelace')).toBeDefined();
    expect(within(quote).getByText('See you at 3')).toBeDefined();
    await user.click(quote);
    expect(document.activeElement).toBe(items()[0]);
  });

  it('counts a quoted message’s attachments, and shows its text as text', () => {
    renderThread({
      messages: [
        mine('m2', 2, 'Thanks', {
          quote: {
            state: 'visible',
            targetId: 'm1',
            authorName: 'Ada Lovelace',
            text: '<b>plans</b>',
            attachmentSummary: '2 photos'
          }
        })
      ]
    });

    const quote = screen.getByRole('button', {name: /^Replying to Ada Lovelace/});
    expect(quote.textContent).toContain('<b>plans</b>. 2 photos');
    expect(quote.querySelector('b')).toBeNull();
  });

  it('says "Message deleted" for a deleted one, and "Earlier message", unpressable, from before the reader joined', () => {
    renderThread({
      messages: [
        mine('m2', 2, 'Sure', {
          quote: {state: 'deleted', targetId: 'm1', authorName: 'Ada Lovelace'}
        }),
        mine('m3', 3, 'Which one?', {quote: {state: 'unavailable'}})
      ]
    });
    const [deleted, earlier] = items();

    expect(
      within(deleted!).getByRole('button', {name: 'Replying to Ada Lovelace: Message deleted'})
    ).toBeDefined();
    expect(within(earlier!).queryByRole('button', {name: /^Replying/})).toBeNull();
    expect(within(earlier!).getByText('Earlier message')).toBeDefined();
    // Then its receipt, in a line of its own.
    expect(spoken(earlier!).trim()).toBe(
      'You, 09:03: Replying to an earlier message. Which one?Sent'
    );
  });

  it('asks for a quoted message that isn’t loaded, and goes to it once it is', async () => {
    let resolve: (found: boolean) => void = () => {};
    const onFindMessage = vi.fn(
      () =>
        new Promise<boolean>(done => {
          resolve = done;
        })
    );
    const reply = mine('m2', 2, 'Sounds good', {
      quote: {state: 'visible', targetId: 'm1', authorName: 'Ada Lovelace', text: 'See you at 3'}
    });
    const {user, rerender} = renderThread({messages: [reply], onFindMessage});

    await user.click(screen.getByRole('button', {name: /^Replying to Ada Lovelace/}));
    expect(onFindMessage).toHaveBeenCalledExactlyOnceWith('m1');

    rerender({messages: [quoted, reply], onFindMessage});
    await act(async () => resolve(true));
    expect(document.activeElement).toBe(items()[0]);
  });
});

describe('reaction chips', () => {
  it('show each reaction used with its count, the reader’s own pressed', () => {
    renderThread({messages: [ada('m1', 0, 'Lunch?', {reactions: summary()})], onReact: vi.fn()});

    const chips = screen.getByRole('radiogroup', {name: 'Reactions'});
    const buttons = within(chips).getAllByRole('radio');
    expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual([
      'Like, 3 people, including you',
      'Celebrate, 1 person'
    ]);
    expect(buttons.map(button => button.getAttribute('aria-checked'))).toEqual(['true', 'false']);
    expect(buttons[0]!.textContent).toContain('3');
  });

  it('shows no chips on a message nobody reacted to, or a deleted one', () => {
    renderThread({
      messages: [
        ada('m1', 0, 'Lunch?', {reactions: summary({counts: {...summary().counts, like: 0, celebrate: 0}, total: 0})}),
        ada('m2', 1, '', {deletedAt: at(8, 9, 5), reactions: summary()})
      ],
      onReact: vi.fn()
    });

    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it('changes the reader’s reaction with a chip, and takes it back with their own', async () => {
    const onReact = vi.fn();
    const {user} = renderThread({
      messages: [ada('m1', 0, 'Lunch?', {reactions: summary()})],
      onReact,
      actionsFor: () => everything
    });

    await user.click(screen.getByRole('radio', {name: 'Celebrate, 1 person'}));
    expect(onReact).toHaveBeenLastCalledWith('m1', 'celebrate');
    await user.click(screen.getByRole('radio', {name: 'Like, 3 people, including you'}));
    expect(onReact).toHaveBeenLastCalledWith('m1', null);
  });

  it('adds another reaction from the picker', async () => {
    const onReact = vi.fn();
    const {user} = renderThread({
      messages: [ada('m1', 0, 'Lunch?', {reactions: summary()})],
      onReact,
      actionsFor: () => everything
    });

    await user.click(screen.getByRole('button', {name: 'Add reaction'}));
    await user.click(await screen.findByRole('button', {name: 'Love'}));
    expect(onReact).toHaveBeenLastCalledWith('m1', 'love');
  });

  it('shows the counts without letting the reader change them when they can’t react', () => {
    renderThread({
      messages: [ada('m1', 0, 'Lunch?', {reactions: summary()})],
      onReact: vi.fn(),
      actionsFor: () => nothing
    });

    for (const chip of screen.getAllByRole('radio')) expect(chip).toHaveProperty('disabled', true);
    expect(screen.queryByRole('button', {name: 'Add reaction'})).toBeNull();
  });
});

describe('the actions menu', () => {
  const menuButton = (item: HTMLElement) =>
    within(item).getByRole('button', {name: /^Actions for /});
  const menuItems = () =>
    screen.getAllByRole('menuitem').map(entry => entry.textContent?.trim());

  it('offers what the reader may do with each message, named for whose it is', async () => {
    const {user} = renderThread({
      actionsFor: message => (message.isOwn ? everything : {...everything, canEdit: false, canDelete: false}),
      onReply: vi.fn(),
      onReact: vi.fn(),
      onEdit: vi.fn(),
      onDelete: vi.fn(),
      onCopyText: vi.fn()
    });
    const [theirs, own] = items();

    expect(menuButton(theirs!).getAttribute('aria-label')).toBe(
      'Actions for the message by Ada Lovelace'
    );
    await user.click(menuButton(own!));
    expect(menuItems()).toEqual(['Reply', 'React', 'Edit', 'Delete…', 'Copy text']);
    await user.keyboard('{Escape}');
    await user.click(menuButton(theirs!));
    expect(menuItems()).toEqual(['Reply', 'React', 'Copy text']);
  });

  it('describes the menu button by the message it acts on', () => {
    renderThread({actionsFor: () => everything, onReply: vi.fn()});

    const button = menuButton(items()[0]!);
    const description = document.getElementById(button.getAttribute('aria-describedby') ?? '');
    expect(description?.textContent).toContain('Lunch?');
  });

  it('replies, edits and copies through the callbacks', async () => {
    const onReply = vi.fn();
    const onEdit = vi.fn();
    const onCopyText = vi.fn();
    const {user} = renderThread({actionsFor: () => everything, onReply, onEdit, onCopyText});

    await user.click(menuButton(items()[1]!));
    await user.click(screen.getByRole('menuitem', {name: 'Reply'}));
    expect(onReply).toHaveBeenCalledExactlyOnceWith('m2');
    await user.click(menuButton(items()[1]!));
    await user.click(screen.getByRole('menuitem', {name: 'Edit'}));
    expect(onEdit).toHaveBeenCalledExactlyOnceWith('m2');
    await user.click(menuButton(items()[1]!));
    await user.click(screen.getByRole('menuitem', {name: 'Copy text'}));
    expect(onCopyText).toHaveBeenCalledExactlyOnceWith('Yes');
  });

  it('reacts from its submenu', async () => {
    const onReact = vi.fn();
    const {user} = renderThread({actionsFor: () => everything, onReact});

    await user.click(menuButton(items()[0]!));
    await user.click(screen.getByRole('menuitem', {name: 'React'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Love'}));
    expect(onReact).toHaveBeenCalledExactlyOnceWith('m1', 'love');
  });

  it('asks before deleting, and deletes only when the reader says so', async () => {
    const onDelete = vi.fn();
    const {user} = renderThread({actionsFor: () => everything, onDelete});

    await user.click(menuButton(items()[1]!));
    await user.click(screen.getByRole('menuitem', {name: 'Delete…'}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Delete message?'});
    expect(dialog.textContent).toContain(
      'Everyone in this conversation will see that a message was deleted.'
    );
    await user.click(within(dialog).getByRole('button', {name: 'Cancel'}));
    expect(onDelete).not.toHaveBeenCalled();

    await user.click(menuButton(items()[1]!));
    await user.click(screen.getByRole('menuitem', {name: 'Delete…'}));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Delete'})
    );
    expect(onDelete).toHaveBeenCalledExactlyOnceWith('m2');
  });

  it('offers "Who reacted" on a message with reactions', async () => {
    const onShowReactions = vi.fn();
    const {user} = renderThread({
      messages: [ada('m1', 0, 'Lunch?', {reactions: summary()})],
      actionsFor: () => everything,
      onShowReactions
    });

    await user.click(menuButton(items()[0]!));
    await user.click(screen.getByRole('menuitem', {name: 'Who reacted'}));
    expect(onShowReactions).toHaveBeenCalledExactlyOnceWith('m1');
  });

  it('offers "Report…" in a section of its own, only when reporting is wired and allowed', async () => {
    const onReport = vi.fn();
    const {user, rerender} = renderThread({
      actionsFor: message => ({...everything, canReport: !message.isOwn}),
      onReply: vi.fn()
    });

    await user.click(menuButton(items()[0]!));
    expect(menuItems()).not.toContain('Report…');
    await user.keyboard('{Escape}');

    rerender({actionsFor: message => ({...everything, canReport: !message.isOwn}), onReply: vi.fn(), onReport});
    await user.click(menuButton(items()[0]!));
    expect(menuItems().at(-1)).toBe('Report…');
    await user.click(screen.getByRole('menuitem', {name: 'Report…'}));
    expect(onReport).toHaveBeenCalledExactlyOnceWith('m1');
    await user.click(menuButton(items()[1]!));
    expect(menuItems()).not.toContain('Report…');
  });

  it('has no menu where there’s nothing to do', () => {
    renderThread({actionsFor: () => nothing});

    expect(screen.queryByRole('button', {name: /^Actions for /})).toBeNull();
  });

  it('opens with Shift+F10 or the context menu key from within the message', async () => {
    const {user} = renderThread({
      messages: [ada('m1', 0, 'Lunch?', {reactions: summary()})],
      actionsFor: () => everything,
      onReply: vi.fn(),
      onReact: vi.fn()
    });

    screen.getByRole('radio', {name: 'Celebrate, 1 person'}).focus();
    await user.keyboard('{Shift>}{F10}{/Shift}');
    expect(await screen.findByRole('menu')).toBeDefined();
    await user.keyboard('{Escape}');
    screen.getByRole('radio', {name: 'Celebrate, 1 person'}).focus();
    await user.keyboard('{ContextMenu}');
    expect(await screen.findByRole('menu')).toBeDefined();
  });
});

describe('the context menu key', () => {
  // Browsers follow Shift+F10 and the context menu key with a `contextmenu` event: the browser's
  // own menu mustn't open over the message's.

  it('keeps the browser’s menu away while the key’s menu is open', async () => {
    const {user} = renderThread({
      messages: [ada('m1', 0, 'Lunch?', {reactions: summary()})],
      actionsFor: () => everything,
      onReply: vi.fn(),
      onReact: vi.fn()
    });
    screen.getByRole('radio', {name: 'Celebrate, 1 person'}).focus();

    await user.keyboard('{Shift>}{F10}{/Shift}');
    await screen.findByRole('menu');

    // Fired where focus is now, in the menu, or where it was (hidden behind the menu).
    expect(fireEvent.contextMenu(document.activeElement!)).toBe(false);
    expect(fireEvent.contextMenu(screen.getAllByRole('listitem', {hidden: true})[0]!)).toBe(false);
  });

  it('leaves the browser’s menu alone otherwise', async () => {
    const {user} = renderThread({
      messages: [ada('m1', 0, 'Lunch?', {reactions: summary()})],
      actionsFor: () => everything,
      onReply: vi.fn(),
      onReact: vi.fn()
    });
    expect(fireEvent.contextMenu(items()[0]!)).toBe(true);

    // Once the key's menu has closed, a right click is the browser's again.
    screen.getByRole('radio', {name: 'Celebrate, 1 person'}).focus();
    await user.keyboard('{ContextMenu}');
    await screen.findByRole('menu');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

    expect(fireEvent.contextMenu(items()[0]!)).toBe(true);
  });
});

describe('the way past the messages', () => {
  // Each message is its own set of tab stops (its menu, its chips): a link first skips them all.

  it('starts with "Skip to message box", which takes focus to the message field', async () => {
    const {user} = renderThread({actionsFor: () => everything, onReply: vi.fn(), composerId: 'message-field'});
    // The composer's field, after the thread.
    const field = document.createElement('textarea');
    field.id = 'message-field';
    document.body.append(field);

    await user.tab();
    const skip = screen.getByRole('link', {name: 'Skip to message box'});
    expect(document.activeElement).toBe(skip);
    expect(skip.getAttribute('href')).toBe('#message-field');
    await user.keyboard('{Enter}');

    expect(document.activeElement).toBe(field);
    field.remove();
  });

  it('has no link without a message field to go to', () => {
    renderThread();

    expect(screen.queryByRole('link', {name: 'Skip to message box'})).toBeNull();
  });
});
