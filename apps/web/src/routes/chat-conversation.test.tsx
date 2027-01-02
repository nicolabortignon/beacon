import {type Conversation, type ConversationMessage, IDEMPOTENCY_KEY_HEADER} from '@beacon/core';
import {initialsHueFor} from '@beacon/tokens';
import {act, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {
  admin,
  conversationId,
  conversationsPageFixture,
  directFixture,
  groupChatFixture,
  member,
  memberOf,
  messageFixture,
  messageId,
  messagesFixture,
  messagesPageFixture,
  owner
} from '../test/chatFixtures';
import {latestSocket} from '../test/fakeWebSocket';
import {colleagues, summaryOf} from '../test/fixtures';
import {
  json,
  type MockRequest,
  type MockRoutes,
  noContent,
  personPhoto,
  problem,
  withPhoto
} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {setScreenWidth} from '../test/screenWidth';

const CONVERSATION = 'GET /api/v1/conversations/:id';
const MESSAGES = 'GET /api/v1/conversations/:id/messages';
const SEND = 'POST /api/v1/conversations/:id/messages';
const READ = 'POST /api/v1/conversations/:id/read';
const MEMBERS = 'GET /api/v1/conversations/:id/members';

function renderConversation(
  conversation: Conversation,
  messages: ConversationMessage[],
  routes: MockRoutes = {}
) {
  return renderApp(`/chat/${conversation.id}`, {
    routes: {
      [CONVERSATION]: () => json(conversation),
      [MESSAGES]: () => json(messagesPageFixture(messages)),
      [READ]: () => json({notifications: 0, chat: 0}),
      'GET /api/v1/me/unread-counts': () => json({notifications: 0, chat: 0}),
      ...routes
    }
  });
}

const thread = () => screen.getByRole('region', {name: /^Messages in /});
const composer = () => screen.getByRole('textbox', {name: /^Message /});

/** The server's answer to a send: message `n` from the reader, with the body sent. */
const sent =
  (n: number, conversation = conversationId(1)) =>
  ({body}: MockRequest) =>
    json(
      messageFixture(n, {
        conversationId: conversation,
        author: summaryOf(owner),
        body: (body as {body: string}).body
      }),
      {status: 201}
    );

describe('a conversation', () => {
  it('shows its messages, Markdown rendered and never as HTML, under its title', async () => {
    renderConversation(directFixture(), [
      messageFixture(1, {body: 'Is **this** <b>bold</b>?'}),
      messageFixture(2, {author: summaryOf(owner), body: 'Only the first'})
    ]);

    expect(await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'})).toBeDefined();
    expect(screen.getByText('Software Engineer · Engineering')).toBeDefined();
    const region = await screen.findByRole('region', {name: 'Messages in Theo Mensah'});
    const items = within(region).getAllByRole('listitem');
    expect(items.map(item => item.textContent)).toEqual([
      expect.stringContaining('Is this <b>bold</b>?'),
      expect.stringContaining('Only the first')
    ]);
    expect(within(items[0]!).getByText('this').tagName).toBe('STRONG');
    expect(region.querySelector('b')).toBeNull();
    expect(document.title).toBe('Theo Mensah · Northwind');
  });

  it('shows people’s initials in their own colour', async () => {
    renderConversation(directFixture(), [messageFixture(1)]);

    const region = await screen.findByRole('region', {name: 'Messages in Theo Mensah'});
    expect(within(region).getByText('TM').dataset.hue).toBe(initialsHueFor(member.id));
    const heading = screen.getByRole('heading', {level: 1, name: 'Theo Mensah'});
    const header = heading.closest('div')?.parentElement as HTMLElement;
    expect(within(header).getByText('TM').dataset.hue).toBe(initialsHueFor(member.id));
  });

  it('shows a group’s members overlapping in its header, not its name’s initials', async () => {
    // A group of 20: the reader, and 19 others, of whom the server lists the first 5.
    const others = [withPhoto(summaryOf(admin), 2), summaryOf(member), ...colleagues(3)];
    renderConversation(
      groupChatFixture(2, {members: others.map(person => memberOf(person)), memberCount: 20}),
      [messageFixture(1)]
    );

    const heading = await screen.findByRole('heading', {level: 1, name: 'Design team'});
    const header = heading.closest('div')?.parentElement as HTMLElement;
    const avatars = within(header).getByText('+16').parentElement!;
    expect(avatars.getAttribute('aria-hidden')).toBe('true');
    // Priya's photo over her initial, then Theo's and Colleague 100's initials in their colours.
    expect(
      Array.from(avatars.querySelectorAll('img')).map(image => image.getAttribute('src'))
    ).toEqual([personPhoto(2).thumb]);
    const initials = within(avatars).getAllByText(/^[A-Z]$/);
    expect(initials.map(circle => circle.textContent)).toEqual(['P', 'T', 'C']);
    expect(initials[1]!.dataset.hue).toBe(initialsHueFor(member.id));
    expect(within(header).queryByText('DT')).toBeNull();
    // Its name and size say who it is, as before.
    expect(within(header).getByText('20 people')).toBeDefined();
  });

  it('shows each of a small group’s others in its header, with no "+N"', async () => {
    renderConversation(groupChatFixture(2, {name: null}), [messageFixture(1)]);

    const heading = await screen.findByRole('heading', {
      level: 1,
      name: 'Priya Raman and Theo Mensah'
    });
    const header = heading.closest('div')?.parentElement as HTMLElement;
    expect(
      within(header)
        .getAllByText(/^[A-Z]{1,2}$/)
        .map(circle => circle.textContent)
    ).toEqual(['P', 'T']);
    expect(within(header).queryByText(/^\+\d+$/)).toBeNull();
  });

  it('explains when its messages can’t be loaded, and tries again', async () => {
    const {user, api} = renderConversation(directFixture(), [], {
      [MESSAGES]: () => problem(503, 'busy')
    });

    expect(await screen.findByText('Messages couldn’t be loaded')).toBeDefined();
    api.on(MESSAGES, () => json(messagesPageFixture([messageFixture(1)])));
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(await within(thread()).findByText('Message number 1')).toBeDefined();
  });

  it('explains when older messages can’t be loaded, and tries again', async () => {
    const {user, api} = renderConversation(directFixture(), [], {
      [MESSAGES]: ({url}) =>
        url.searchParams.get('before')
          ? problem(503, 'busy')
          : json(messagesPageFixture(messagesFixture(2, 3), messageId(3)))
    });

    expect(await screen.findByText('Older messages couldn’t be loaded')).toBeDefined();
    // The messages already loaded stay.
    expect(within(thread()).getAllByRole('listitem')).toHaveLength(2);
    api.on(MESSAGES, ({url}) =>
      url.searchParams.get('before')
        ? json(messagesPageFixture(messagesFixture(2)))
        : json(messagesPageFixture(messagesFixture(2, 3), messageId(3)))
    );
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    await waitFor(() => expect(within(thread()).getAllByRole('listitem')).toHaveLength(4));
    expect(screen.queryByText('Older messages couldn’t be loaded')).toBeNull();
    expect(screen.queryByText('Messages couldn’t be loaded')).toBeNull();
  });

  it('marks where unread messages start, and marks them read', async () => {
    const {api} = renderConversation(
      directFixture(1, {unreadCount: 2, lastReadMessageId: messageId(1)}),
      messagesFixture(3)
    );

    expect(await screen.findByRole('heading', {name: 'Unread messages'})).toBeDefined();
    await waitFor(() => expect(api.calls(READ)).toHaveLength(1));
    expect(api.calls(READ)[0]?.body).toEqual({upTo: messageId(3)});
  });

  it('draws no unread line when nothing was unread', async () => {
    const {api} = renderConversation(
      directFixture(1, {lastReadMessageId: messageId(3)}),
      messagesFixture(3)
    );

    await screen.findByRole('region', {name: 'Messages in Theo Mensah'});
    expect(screen.queryByRole('heading', {name: 'Unread messages'})).toBeNull();
    expect(api.calls(READ)).toEqual([]);
  });

  it('loads older messages', async () => {
    const {api} = renderConversation(directFixture(), [], {
      [MESSAGES]: ({url}) =>
        url.searchParams.get('before') === messageId(3)
          ? json(messagesPageFixture(messagesFixture(2)))
          : json(messagesPageFixture(messagesFixture(2, 3), messageId(3)))
    });

    // Without a layout, the thread is always at its top, so it asks straight away.
    await waitFor(() => expect(within(thread()).getAllByRole('listitem')).toHaveLength(4));
    expect(api.calls(MESSAGES).at(-1)?.url.searchParams.get('before')).toBe(messageId(3));
  });

  it('sends a message, showing it at once', async () => {
    let answer: (() => void) | undefined;
    const {user, api} = renderConversation(directFixture(), [messageFixture(1)], {
      [SEND]: request =>
        new Promise(resolve => {
          answer = () => resolve(sent(2)(request));
        })
    });

    await user.type(await screen.findByRole('textbox', {name: 'Message Theo Mensah'}), 'Lunch?');
    await user.keyboard('{Enter}');

    expect(await within(thread()).findByText('Sending…')).toBeDefined();
    expect(within(thread()).getByText('Lunch?')).toBeDefined();
    await waitFor(() => expect(answer).toBeDefined());
    act(() => answer?.());

    expect(await within(thread()).findByText('Sent')).toBeDefined();
    const [request] = api.calls(SEND);
    expect(request?.body).toEqual({body: 'Lunch?'});
    expect(request?.headers.get(IDEMPOTENCY_KEY_HEADER)).toBeTruthy();
    expect(within(thread()).getAllByRole('listitem')).toHaveLength(2);
  });

  it('keeps a message that wasn’t sent, and tries again with the same key', async () => {
    const {user, api} = renderConversation(directFixture(), [messageFixture(1)], {
      [SEND]: () => problem(503, 'busy')
    });

    await user.type(await screen.findByRole('textbox', {name: 'Message Theo Mensah'}), 'Hello');
    await user.keyboard('{Enter}');

    expect(await within(thread()).findByText('Not sent')).toBeDefined();
    expect(await screen.findByText(/^Your message wasn’t sent\./)).toBeDefined();
    api.on(SEND, sent(2));
    await user.click(within(thread()).getByRole('button', {name: 'Try again'}));

    expect(await within(thread()).findByText('Sent')).toBeDefined();
    const [first, second] = api.calls(SEND);
    expect(second?.headers.get(IDEMPOTENCY_KEY_HEADER)).toBe(
      first?.headers.get(IDEMPOTENCY_KEY_HEADER)
    );
  });

  it('shows others’ messages as they arrive, and marks them read', async () => {
    const {api} = renderConversation(directFixture(), [messageFixture(1)]);
    await screen.findByRole('region', {name: 'Messages in Theo Mensah'});
    const socket = latestSocket();
    socket.ready();

    socket.send('message.created', {
      conversationId: conversationId(1),
      message: messageFixture(2, {body: 'Are you *around*?'})
    });

    expect(await within(thread()).findByText('around')).toBeDefined();
    // Screen readers hear it through the shared announcer.
    await waitFor(() =>
      expect(document.body.textContent).toContain('Theo Mensah: Are you around?')
    );
    await waitFor(() => expect(api.calls(READ).at(-1)?.body).toEqual({upTo: messageId(2)}));
  });

  it('says why the composer is off in a one-to-one with someone deactivated', async () => {
    renderConversation(
      directFixture(1, {
        members: [memberOf(member, {active: false})],
        viewer: {canSend: false, canRename: false, canManageMembers: false, canLeave: false}
      }),
      [messageFixture(1)]
    );

    expect(await screen.findByText('Account deactivated')).toBeDefined();
    const field = await screen.findByRole('textbox', {name: 'Message Theo Mensah'});
    expect(field.hasAttribute('disabled')).toBe(true);
    // The reason is @beacon/core's, shared with the mobile app.
    expect(
      screen.getByText('Theo Mensah’s account is deactivated, so they can’t receive messages.')
    ).toBeDefined();
    expect(field.getAttribute('aria-describedby')).toBeTruthy();
  });

  it('says so when the conversation isn’t available', async () => {
    const {user, router} = renderConversation(directFixture(), [], {
      [CONVERSATION]: () => problem(404, 'not_found'),
      'GET /api/v1/conversations': () => json(conversationsPageFixture([]))
    });

    expect(
      await screen.findByRole('heading', {level: 1, name: 'This conversation isn’t available'})
    ).toBeDefined();
    await user.click(screen.getByRole('link', {name: 'Go to Chat'}));
    await waitFor(() => expect(router.state.location.pathname).toBe('/chat'));
  });

  it('has no page for an address that isn’t a conversation', async () => {
    const {api} = renderApp('/chat/not-a-conversation');

    expect(await screen.findByRole('heading', {level: 1, name: 'Page not found'})).toBeDefined();
    expect(api.calls(CONVERSATION)).toEqual([]);
  });

  it('fills the window, with the thread scrolling inside it', async () => {
    const {container} = renderConversation(directFixture(), []);

    await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'});
    expect(container.querySelector('[data-fills-window]')).not.toBeNull();
  });

  it('goes back to the list', async () => {
    const {user, router} = renderConversation(directFixture(), [], {
      'GET /api/v1/conversations': () => json(conversationsPageFixture([directFixture()]))
    });

    const breadcrumbs = await screen.findByRole('navigation', {name: 'Breadcrumbs'});
    expect(within(breadcrumbs).getAllByText('Theo Mensah').length).toBeGreaterThan(0);
    // S2 draws the crumbs twice, once to measure them.
    const [chat] = within(breadcrumbs).getAllByRole('link', {name: 'Chat'});
    await user.click(chat!);

    await waitFor(() => expect(router.state.location.pathname).toBe('/chat'));
    expect(document.querySelector('[data-fills-window]')).toBeNull();
  });
});

/** Whether `first` comes before `second` in the document, as reading and focus order go. */
const comesBefore = (first: Node, second: Node) =>
  Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('a conversation beside the list', () => {
  const LIST = 'GET /api/v1/conversations';

  it('sits beside the conversations from 1280px, marked in the list, filling the window', async () => {
    setScreenWidth(1280);
    const {container} = renderConversation(directFixture(), [messageFixture(1)], {
      [LIST]: () => json(conversationsPageFixture([groupChatFixture(2), directFixture(1)]))
    });

    const nav = await screen.findByRole('navigation', {name: 'Conversations'});
    const grid = await within(nav).findByRole('grid', {name: 'Conversations'});
    expect(
      await within(grid).findByRole('row', {name: /^Theo Mensah, current conversation, /})
    ).toBeDefined();
    expect(
      within(grid).getByRole('row', {name: /^Design team, /}).getAttribute('aria-label')
    ).not.toContain('current conversation');
    const region = await screen.findByRole('region', {name: 'Messages in Theo Mensah'});
    // The list, then the thread, then the composer: reading and focus order follow the screen.
    expect(comesBefore(nav, region)).toBe(true);
    expect(comesBefore(region, composer())).toBe(true);
    expect(screen.getAllByRole('heading', {level: 1}).map(heading => heading.textContent)).toEqual(
      ['Theo Mensah']
    );
    expect(within(nav).getByRole('heading', {level: 2, name: 'Chat'})).toBeDefined();
    // The list beside it is the way back up, so the header has no "Chat ›" breadcrumbs.
    expect(screen.queryByRole('navigation', {name: 'Breadcrumbs'})).toBeNull();
    expect(container.querySelector('[data-fills-window]')).not.toBeNull();
  });

  it('keeps the list in place while moving to another conversation', async () => {
    setScreenWidth(1280);
    const group = groupChatFixture(2);
    const {user, router} = renderConversation(directFixture(), [], {
      [LIST]: () => json(conversationsPageFixture([group, directFixture(1)])),
      [CONVERSATION]: ({params}) => json(params.id === group.id ? group : directFixture())
    });
    const nav = await screen.findByRole('navigation', {name: 'Conversations'});
    const grid = await within(nav).findByRole('grid', {name: 'Conversations'});

    await user.click(
      within(await within(grid).findByRole('row', {name: /^Design team, /})).getByText(
        'Design team'
      )
    );

    await waitFor(() => expect(router.state.location.pathname).toBe(`/chat/${group.id}`));
    expect(await screen.findByRole('heading', {level: 1, name: 'Design team'})).toBeDefined();
    expect(within(nav).getByRole('grid', {name: 'Conversations'})).toBe(grid);
    await waitFor(() =>
      expect(
        within(grid).getByRole('row', {name: /^Design team, 3 people, current conversation, /})
      ).toBeDefined()
    );
  });

  it.each([390, 1024])('is the conversation alone at %ipx, filling the window', async width => {
    setScreenWidth(width);
    const {container, api} = renderConversation(directFixture(), [messageFixture(1)]);

    await screen.findByRole('region', {name: 'Messages in Theo Mensah'});
    expect(screen.queryByRole('navigation', {name: 'Conversations'})).toBeNull();
    expect(api.calls(LIST)).toHaveLength(0);
    expect(container.querySelector('[data-fills-window]')).not.toBeNull();
  });
});

describe('a group conversation', () => {
  const group = groupChatFixture();

  it('lists its people', async () => {
    const {user} = renderConversation(group, [], {
      [MEMBERS]: () =>
        json({
          items: [
            memberOf(owner, {role: 'admin'}),
            memberOf(admin),
            memberOf(member, {active: false})
          ]
        })
    });

    expect(await screen.findByText('3 people')).toBeDefined();
    await user.click(screen.getByRole('button', {name: 'More actions'}));
    await user.click(await screen.findByRole('menuitem', {name: 'People'}));

    const dialog = await screen.findByRole('dialog', {name: 'People (3)'});
    const rows = await within(dialog).findAllByRole('row');
    expect(rows.map(row => row.textContent)).toEqual([
      expect.stringContaining('Maya Lindqvist (you)Admin · Chief Operating Officer · Operations'),
      expect.stringContaining('Priya RamanPeople Partner · People'),
      expect.stringContaining('Theo MensahDeactivated · Software Engineer · Engineering')
    ]);
  });

  it('can be left, after asking', async () => {
    const {user, api, router} = renderConversation(group, [], {
      'DELETE /api/v1/conversations/:id/members/:userId': () => noContent(),
      'GET /api/v1/conversations': () => json(conversationsPageFixture([]))
    });

    await user.click(await screen.findByRole('button', {name: 'More actions'}));
    await user.click(await screen.findByRole('menuitem', {name: /^Leave conversation/}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Leave Design team?'});
    await user.click(within(dialog).getByRole('button', {name: 'Leave'}));

    await waitFor(() => expect(router.state.location.pathname).toBe('/chat'));
    expect(api.calls('DELETE /api/v1/conversations/:id/members/:userId')[0]?.params).toEqual({
      id: group.id,
      userId: owner.id
    });
    expect(await screen.findByText('You left Design team.')).toBeDefined();
  });

  it('says so when its people can’t be loaded', async () => {
    const {user} = renderConversation(group, [], {[MEMBERS]: () => problem(503, 'busy')});

    await user.click(await screen.findByRole('button', {name: 'More actions'}));
    await user.click(await screen.findByRole('menuitem', {name: 'People'}));

    const dialog = await screen.findByRole('dialog', {name: 'People (3)'});
    expect(
      await within(dialog).findByText('The people in this conversation couldn’t be loaded')
    ).toBeDefined();
  });

  it('stays open, and says why, when leaving fails', async () => {
    const {user, router} = renderConversation(group, [], {
      'DELETE /api/v1/conversations/:id/members/:userId': () => problem(503, 'busy')
    });

    await user.click(await screen.findByRole('button', {name: 'More actions'}));
    await user.click(await screen.findByRole('menuitem', {name: /^Leave conversation/}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Leave Design team?'});
    await user.click(within(dialog).getByRole('button', {name: 'Leave'}));

    expect(
      await screen.findByText(
        'You couldn’t leave Design team. Beacon ran into a problem. Try again in a moment.'
      )
    ).toBeDefined();
    expect(router.state.location.pathname).toBe(`/chat/${group.id}`);
  });

  it('offers a one-to-one’s profile instead', async () => {
    const {user} = renderConversation(directFixture(), []);

    await user.click(await screen.findByRole('button', {name: 'More actions'}));

    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      'View profile'
    ]);
  });
});
