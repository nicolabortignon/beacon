import type {Conversation} from '@beacon/core';
// The style macro, called as a plain function, names the classes a macro call would make.
import {style} from '@react-spectrum/s2/style';
import {act, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {conversationsQuery} from '../lib/chat';
import {
  admin,
  conversationId,
  conversationsPageFixture,
  directFixture,
  groupChatFixture,
  member,
  messagesPageFixture,
  owner
} from '../test/chatFixtures';
import {colleagues, summaryOf} from '../test/fixtures';
import {latestSocket} from '../test/fakeWebSocket';
import {json, type MockRoutes, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {setScreenWidth} from '../test/screenWidth';

const LIST = 'GET /api/v1/conversations';
const DIRECTORY = 'GET /api/v1/users';
const START_DIRECT = 'POST /api/v1/conversations/direct';
const CREATE = 'POST /api/v1/conversations';

/** The conversation pages a test opens, with nothing in them yet. */
const conversationRoutes = (conversation: Conversation): MockRoutes => ({
  'GET /api/v1/conversations/:id': () => json(conversation),
  'GET /api/v1/conversations/:id/messages': () => json(messagesPageFixture([]))
});

function renderChat(conversations: Conversation[], routes: MockRoutes = {}) {
  return renderApp('/chat', {
    routes: {
      [LIST]: () => json(conversationsPageFixture(conversations)),
      'GET /api/v1/me/unread-counts': () => json({notifications: 0, chat: 1}),
      ...routes
    }
  });
}

async function list() {
  const grid = await screen.findByRole('grid', {name: 'Conversations'});
  await within(grid).findAllByRole('row');
  return grid;
}

describe('the chat page', () => {
  it('lists conversations, latest first, with what was said last and what’s unread', async () => {
    renderChat([groupChatFixture(2, {unreadCount: 3}), directFixture(1, {unreadCount: 100})]);

    expect(await screen.findByRole('heading', {level: 1, name: 'Chat'})).toBeDefined();
    const rows = within(await list()).getAllByRole('row');
    expect(rows.map(row => row.getAttribute('aria-label'))).toEqual([
      expect.stringMatching(/^Design team, 3 people, 3 unread, .*\. Priya Raman: The new icons are in$/),
      expect.stringMatching(/^Theo Mensah, 99\+ unread, .*\. Message number 1$/)
    ]);
  });

  it('opens a conversation from its row', async () => {
    const {user, router} = renderChat([directFixture()], conversationRoutes(directFixture()));

    await user.click(within(await list()).getByText('Theo Mensah'));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/chat/${conversationId(1)}`));
    expect(await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'})).toBeDefined();
  });

  it('says so when there are no conversations yet', async () => {
    renderChat([]);

    expect(await screen.findByText('No conversations yet')).toBeDefined();
  });

  it('explains when the list can’t be loaded, and tries again', async () => {
    const {user, api} = renderChat([], {[LIST]: () => problem(503, 'busy')});

    expect(await screen.findByText('Your conversations couldn’t be loaded')).toBeDefined();
    api.on(LIST, () => json(conversationsPageFixture([directFixture()])));
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(within(await list()).getAllByRole('row')).toHaveLength(1);
  });

  it('shows more conversations on request', async () => {
    const {user, api} = renderChat([], {
      [LIST]: ({url}) =>
        url.searchParams.get('cursor') === 'next'
          ? json(conversationsPageFixture([directFixture()]))
          : json(conversationsPageFixture([groupChatFixture()], 'next'))
    });

    await user.click(await screen.findByRole('button', {name: 'Show more conversations'}));

    await waitFor(() => expect(within(screen.getByRole('grid')).getAllByRole('row')).toHaveLength(2));
    expect(api.calls(LIST).at(-1)?.url.searchParams.get('cursor')).toBe('next');
    expect(screen.queryByRole('button', {name: 'Show more conversations'})).toBeNull();
  });

  it('badges Chat with the conversations that have unread messages', async () => {
    renderChat([directFixture(1, {unreadCount: 2})]);

    const nav = await screen.findByRole('navigation', {name: 'Main'});
    await waitFor(() => expect(within(nav).getByRole('link', {name: 'Chat, 1 unread'})).toBeDefined());
  });
});

/** Whether `first` comes before `second` in the document, as reading and focus order go. */
const comesBefore = (first: Node, second: Node) =>
  Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

const pageWidth = () => document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth;

// Betelgeuse, part 5: presence and typing in the list.
describe('the chat list, live', () => {
  it('watches the one-to-ones’ other people, and marks who is active', async () => {
    renderChat([groupChatFixture(), directFixture()]);
    await list();
    const socket = latestSocket();
    socket.ready();

    await waitFor(() =>
      expect(socket.sentMessages.filter(message => message.type === 'presence.watch')).toEqual([
        {type: 'presence.watch', data: {userIds: [member.id]}}
      ])
    );
    socket.send('presence', {people: [{userId: member.id, active: true}]});

    const [, direct] = within(await list()).getAllByRole('row');
    await waitFor(() =>
      expect(direct!.getAttribute('aria-label')).toMatch(/^Theo Mensah, active now, /)
    );
    expect(direct!.querySelector('[data-presence]')).not.toBeNull();
  });

  it('says who is typing in place of the last message', async () => {
    renderChat([groupChatFixture(), directFixture()]);
    await list();
    const socket = latestSocket();
    socket.ready();

    socket.send('typing.started', {conversationId: conversationId(2), userId: admin.id});

    const [group] = within(await list()).getAllByRole('row');
    expect(await within(group!).findByText('Priya Raman is typing…')).toBeDefined();
    expect(group!.getAttribute('aria-label')).toMatch(/\. Priya Raman is typing…$/);
  });
});

describe('the chat page below 1280px', () => {
  it.each([390, 1024])('is a page of its own at %ipx, growing with the list', async width => {
    setScreenWidth(width);
    const {container} = renderChat([directFixture()]);

    expect(await screen.findByRole('heading', {level: 1, name: 'Chat'})).toBeDefined();
    expect(within(await list()).getAllByRole('row')).toHaveLength(1);
    expect(screen.getByRole('button', {name: 'New chat'})).toBeDefined();
    expect(screen.queryByRole('navigation', {name: 'Conversations'})).toBeNull();
    expect(screen.queryByText('Choose a conversation')).toBeNull();
    expect(pageWidth()).toBe('full');
    expect(container.querySelector('[data-fills-window]')).toBeNull();
  });
});

describe('the chat split view, from 1280px', () => {
  it('lists the conversations beside a pane to choose one, filling the window', async () => {
    setScreenWidth(1280);
    const {container} = renderChat([groupChatFixture(2), directFixture(1)]);

    const nav = await screen.findByRole('navigation', {name: 'Conversations'});
    expect(within(nav).getByRole('heading', {level: 1, name: 'Chat'})).toBeDefined();
    expect(within(nav).getByRole('button', {name: 'New chat'})).toBeDefined();
    const grid = await within(nav).findByRole('grid', {name: 'Conversations'});
    expect(await within(grid).findAllByRole('row')).toHaveLength(2);
    const choose = await screen.findByRole('heading', {level: 2, name: 'Choose a conversation'});
    expect(nav.contains(choose)).toBe(false);
    expect(comesBefore(nav, choose)).toBe(true);
    expect(screen.getByText('Or start a new one with New chat')).toBeDefined();
    // One h1, the pane's, the focus target after navigating; one accent, New chat.
    expect(screen.getAllByRole('heading', {level: 1})).toHaveLength(1);
    expect(screen.getAllByRole('button', {name: 'New chat'})).toHaveLength(1);
    expect(container.querySelector('[data-fills-window]')).not.toBeNull();
    await waitFor(() => expect(document.title).toBe('Chat · Northwind'));
  });

  it('keeps what’s inside the list pane within it as it scrolls by itself', async () => {
    setScreenWidth(1280);
    renderChat([directFixture()]);
    const nav = await screen.findByRole('navigation', {name: 'Conversations'});
    // A scrolling pane is its absolutely positioned descendants' containing block (visually hidden
    // words, marks), or they escape it and lengthen the page below the frame (the thread's bug).
    const positioned = style({position: 'relative'})
      .split(' ')
      .filter(name => name !== '' && !name.startsWith('-macro-static-'));

    expect(positioned.length).toBeGreaterThan(0);
    expect(nav.className.split(' ')).toEqual(expect.arrayContaining(positioned));
  });

  it('keeps asking to choose after a background refresh fails, as the list keeps its rows', async () => {
    setScreenWidth(1280);
    let isDown = false;
    const conversations = [groupChatFixture(2), directFixture(1)];
    const {queryClient} = renderChat([], {
      [LIST]: () => (isDown ? problem(503, 'busy') : json(conversationsPageFixture(conversations)))
    });
    await screen.findByRole('heading', {level: 2, name: 'Choose a conversation'});

    isDown = true;
    await act(() => queryClient.refetchQueries({queryKey: conversationsQuery.queryKey}));

    await waitFor(() =>
      expect(queryClient.getQueryState(conversationsQuery.queryKey)?.status).toBe('error')
    );
    expect(screen.getByRole('heading', {level: 2, name: 'Choose a conversation'})).toBeDefined();
  });

  it('says there are none yet in the open pane, and not again in the list', async () => {
    setScreenWidth(1280);
    renderChat([]);

    expect(
      await screen.findByRole('heading', {level: 2, name: 'No conversations yet'})
    ).toBeDefined();
    expect(screen.getAllByText('No conversations yet')).toHaveLength(1);
    const nav = screen.getByRole('navigation', {name: 'Conversations'});
    expect(within(nav).queryByRole('grid')).toBeNull();
    expect(screen.queryByText('Choose a conversation')).toBeNull();
  });

  it('opens a conversation beside the list, which stays put and marks it', async () => {
    setScreenWidth(1280);
    const {user, router} = renderChat(
      [groupChatFixture(2), directFixture(1)],
      conversationRoutes(directFixture(1))
    );
    const nav = await screen.findByRole('navigation', {name: 'Conversations'});
    const grid = await within(nav).findByRole('grid', {name: 'Conversations'});

    const row = await within(grid).findByRole('row', {name: /^Theo Mensah, /});
    await user.click(within(row).getByText('Theo Mensah'));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/chat/${conversationId(1)}`));
    expect(await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'})).toBeDefined();
    expect(screen.getAllByRole('heading', {level: 1})).toHaveLength(1);
    expect(within(nav).getByRole('heading', {level: 2, name: 'Chat'})).toBeDefined();
    // The same list, not drawn afresh: it keeps its place between conversations.
    expect(screen.getByRole('navigation', {name: 'Conversations'})).toBe(nav);
    expect(within(nav).getByRole('grid', {name: 'Conversations'})).toBe(grid);
    await waitFor(() =>
      expect(
        within(grid).getByRole('row', {name: /^Theo Mensah, current conversation, /})
      ).toBeDefined()
    );
    expect(
      within(grid).getByRole('row', {name: /^Design team, /}).getAttribute('aria-label')
    ).not.toContain('current conversation');
    expect(screen.queryByText('Choose a conversation')).toBeNull();
  });

  it('moves focus to the new page’s h1: the conversation’s title, then the pane’s "Chat"', async () => {
    setScreenWidth(1280);
    const {user, router} = renderChat([directFixture(1)], conversationRoutes(directFixture(1)));
    const nav = await screen.findByRole('navigation', {name: 'Conversations'});
    const grid = await within(nav).findByRole('grid', {name: 'Conversations'});

    await user.click(within(await within(grid).findByRole('row')).getByText('Theo Mensah'));
    const title = await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'});
    await waitFor(() => expect(document.activeElement).toBe(title));

    // Beside the list there are no breadcrumbs; the app's own Chat link goes back to /chat.
    expect(screen.queryByRole('navigation', {name: 'Breadcrumbs'})).toBeNull();
    const [chat] = within(screen.getByRole('navigation', {name: 'Main'})).getAllByRole('link', {
      name: /^Chat/
    });
    await user.click(chat!);

    await waitFor(() => expect(router.state.location.pathname).toBe('/chat'));
    const heading = await within(nav).findByRole('heading', {level: 1, name: 'Chat'});
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(await screen.findByText('Choose a conversation')).toBeDefined();
  });
});

describe('starting a chat', () => {
  const directory: MockRoutes = {
    [DIRECTORY]: ({url}) => {
      const q = url.searchParams.get('q') ?? '';
      const everyone = [summaryOf(owner), summaryOf(admin), summaryOf(member), ...colleagues(2)];
      return json({
        items: everyone.filter(person => person.displayName.toLowerCase().includes(q.toLowerCase())),
        nextCursor: null
      });
    }
  };

  async function openDialog(user: ReturnType<typeof renderChat>['user']) {
    await user.click(await screen.findByRole('button', {name: 'New chat'}));
    await screen.findByRole('dialog', {name: 'New chat'});
  }

  /** The dialog as it is now: S2 may render it afresh. */
  const dialog = () => screen.getByRole('dialog', {name: 'New chat'});

  const matches = () => within(dialog()).getByRole('grid', {name: 'Matching people'});

  async function choose(user: ReturnType<typeof renderChat>['user'], typed: string, name: RegExp) {
    await user.type(within(dialog()).getByRole('searchbox', {name: 'Find people'}), typed);
    await user.click(within(await within(matches()).findByRole('row', {name})).getByText(name));
  }

  it('opens the one-to-one with the one person chosen', async () => {
    const started = directFixture(1, {lastMessage: null, unreadCount: 0});
    const {user, api, router} = renderChat([], {
      ...directory,
      ...conversationRoutes(started),
      [START_DIRECT]: () => json(started, {status: 201})
    });

    await openDialog(user);
    await choose(user, 'theo', /Theo Mensah/);
    expect(within(dialog()).getByRole('row', {name: 'Theo Mensah'})).toBeDefined();
    await user.click(within(dialog()).getByRole('button', {name: 'Start chat'}));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/chat/${started.id}`));
    expect(api.calls(START_DIRECT)[0]?.body).toEqual({userId: member.id});
    expect(await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'})).toBeDefined();
  });

  it('starts a group with two or more people, named or not', async () => {
    const group = groupChatFixture(2, {name: 'Launch', lastMessage: null});
    const {user, api, router} = renderChat([], {
      ...directory,
      ...conversationRoutes(group),
      [CREATE]: () => json(group, {status: 201})
    });

    await openDialog(user);
    expect(within(dialog()).queryByRole('textbox', {name: 'Group name'})).toBeNull();
    await choose(user, 'priya', /Priya Raman/);
    await choose(user, 'theo', /Theo Mensah/);
    await user.type(within(dialog()).getByRole('textbox', {name: 'Group name'}), ' Launch ');
    await user.click(within(dialog()).getByRole('button', {name: 'Start group chat'}));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/chat/${group.id}`));
    expect(api.calls(CREATE)[0]?.body).toEqual({memberIds: [admin.id, member.id], name: 'Launch'});
  });

  it('doesn’t offer the reader, or anyone chosen already', async () => {
    const {user} = renderChat([], directory);
    const offered = () => within(matches()).queryAllByRole('row').map(row => row.textContent);

    await openDialog(user);
    await user.type(within(dialog()).getByRole('searchbox', {name: 'Find people'}), 'a');
    await waitFor(() => expect(offered()).toContainEqual(expect.stringContaining('Priya Raman')));
    expect(offered()).not.toContainEqual(expect.stringContaining('Maya Lindqvist'));

    await user.click(within(matches()).getByText('Priya Raman'));
    await user.type(within(dialog()).getByRole('searchbox', {name: 'Find people'}), 'a');
    await waitFor(() => expect(offered()).toContainEqual(expect.stringContaining('Theo Mensah')));
    expect(offered()).not.toContainEqual(expect.stringContaining('Priya Raman'));
  });

  it('chooses the first match with Enter', async () => {
    const {user} = renderChat([], directory);

    await openDialog(user);
    const field = within(dialog()).getByRole('searchbox', {name: 'Find people'});
    await user.type(field, 'theo');
    await within(matches()).findByRole('row', {name: /Theo Mensah/});
    await user.keyboard('{Enter}');

    expect(within(dialog()).getByRole('row', {name: 'Theo Mensah'})).toBeDefined();
    expect((field as HTMLInputElement).value).toBe('');
  });

  it('says why a chat couldn’t be started, and stays open', async () => {
    const {user} = renderChat([], {
      ...directory,
      [START_DIRECT]: () => problem(422, 'validation_failed')
    });

    await openDialog(user);
    await choose(user, 'theo', /Theo Mensah/);
    await user.click(within(dialog()).getByRole('button', {name: 'Start chat'}));

    expect(
      await within(dialog()).findByText(
        'Some of these people can’t be added to a chat. Remove them and try again.'
      )
    ).toBeDefined();
    expect(screen.getByRole('dialog', {name: 'New chat'})).toBeDefined();
  });
});
