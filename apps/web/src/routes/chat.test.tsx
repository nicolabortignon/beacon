import type {Conversation} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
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
import {json, type MockRoutes, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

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
