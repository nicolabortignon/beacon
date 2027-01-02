import type {Conversation, ConversationMessage, ReactionSummary} from '@beacon/core';
import {act, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {
  directFixture,
  member,
  messageFixture,
  messageId,
  messagesPageFixture,
  messageTime,
  owner
} from '../test/chatFixtures';
import {summaryOf} from '../test/fixtures';
import {json, type MockRequest, type MockRoutes, noContent, problem} from '../test/mockApi';
import {lastAnnouncement} from '../test/announcements';
import {latestSocket} from '../test/fakeWebSocket';
import {renderApp} from '../test/renderApp';

// Bellatrix, part 5: reacting to, replying to, editing and deleting messages in a conversation.

const CONVERSATION = 'GET /api/v1/conversations/:id';
const MESSAGES = 'GET /api/v1/conversations/:id/messages';
const SEND = 'POST /api/v1/conversations/:id/messages';
const EDIT = 'PATCH /api/v1/conversations/:id/messages/:messageId';
const DELETE = 'DELETE /api/v1/conversations/:id/messages/:messageId';
const REACT = 'PUT /api/v1/conversations/:id/messages/:messageId/reaction';
const REACTORS = 'GET /api/v1/conversations/:id/messages/:messageId/reactions';

const reactions = (fields: Partial<ReactionSummary> = {}): ReactionSummary => ({
  counts: {like: 2, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0},
  total: 2,
  viewerReaction: null,
  ...fields
});

/** Theo's message 1, liked twice, and the reader's message 2, sent just now. */
function thread(): ConversationMessage[] {
  return [
    messageFixture(1, {body: 'Lunch at noon?', reactions: reactions()}),
    messageFixture(2, {
      author: summaryOf(owner),
      body: 'Sounds *good*',
      createdAt: new Date(Date.now() - 60_000).toISOString()
    })
  ];
}

function renderConversation(
  messages: ConversationMessage[] = thread(),
  routes: MockRoutes = {},
  conversation: Conversation = directFixture()
) {
  return renderApp(`/chat/${conversation.id}`, {
    routes: {
      [CONVERSATION]: () => json(conversation),
      [MESSAGES]: () => json(messagesPageFixture(messages)),
      'POST /api/v1/conversations/:id/read': () => json({notifications: 0, chat: 0}),
      'GET /api/v1/me/unread-counts': () => json({notifications: 0, chat: 0}),
      ...routes
    }
  });
}

const region = () => screen.findByRole('region', {name: /^Messages in /});
const composer = () => screen.getByRole<HTMLTextAreaElement>('textbox', {name: /^Message /});
async function messageItems() {
  return (await region()).querySelectorAll<HTMLElement>('ol > li');
}

describe('reacting', () => {
  it('shows the reader’s reaction at once, and sends it', async () => {
    const {user, api} = renderConversation(thread(), {
      [REACT]: () => json(reactions({counts: {...reactions().counts, like: 3}, total: 3, viewerReaction: 'like'}))
    });
    const [theirs] = await messageItems();

    await user.click(within(theirs!).getByRole('radio', {name: 'Like, 2 people'}));

    expect(within(theirs!).getByRole('radio', {name: 'Like, 3 people, including you'})).toBeDefined();
    await waitFor(() => expect(api.calls(REACT)).toHaveLength(1));
    expect(api.calls(REACT)[0]?.params).toMatchObject({messageId: messageId(1)});
  });

  it('takes it back, and says why, when the server refuses', async () => {
    const {user} = renderConversation(thread(), {
      [REACT]: () => problem(403, 'forbidden', {detail: 'This message was deleted.'})
    });
    const [theirs] = await messageItems();

    await user.click(within(theirs!).getByRole('radio', {name: 'Like, 2 people'}));

    expect(await screen.findByText('Your reaction wasn’t saved. This message was deleted.')).toBeDefined();
    expect(within(theirs!).getByRole('radio', {name: 'Like, 2 people'})).toBeDefined();
  });

  it('lists who reacted', async () => {
    const {user} = renderConversation(thread(), {
      [REACTORS]: () =>
        json({
          items: [{user: summaryOf(member), type: 'like', reactedAt: messageTime(3)}],
          nextCursor: null
        })
    });
    const [theirs] = await messageItems();

    await user.click(within(theirs!).getByRole('button', {name: 'Actions for the message by Theo Mensah'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Who reacted'}));

    const dialog = await screen.findByRole('dialog', {name: 'Who reacted'});
    const people = await within(dialog).findByRole('list', {name: 'People who reacted'});
    expect(within(people).getByText('Theo Mensah')).toBeDefined();
  });
});

describe('replying', () => {
  it('answers a message, sending the ID of the one it quotes, and shows the quote', async () => {
    const {user, api} = renderConversation(thread(), {
      [SEND]: ({body}: MockRequest) =>
        json(
          messageFixture(3, {
            author: summaryOf(owner),
            body: (body as {body: string}).body,
            replyTo: {
              state: 'visible',
              id: messageId(1),
              author: summaryOf(member),
              excerpt: 'Lunch at noon?',
              attachmentCount: 0
            }
          }),
          {status: 201}
        )
    });
    const [theirs] = await messageItems();

    await user.click(within(theirs!).getByRole('button', {name: 'Actions for the message by Theo Mensah'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Reply'}));

    expect(screen.getByText('Replying to Theo Mensah')).toBeDefined();
    await waitFor(() => expect(document.activeElement).toBe(composer()));
    await user.type(composer(), 'Yes please{Enter}');

    await waitFor(() => expect(api.calls(SEND)).toHaveLength(1));
    expect(api.calls(SEND)[0]?.body).toEqual({body: 'Yes please', replyToId: messageId(1)});
    expect(screen.queryByText('Replying to Theo Mensah')).toBeNull();
    const items = await messageItems();
    expect(
      within(items[2]!).getByRole('button', {name: 'Replying to Theo Mensah: Lunch at noon?'})
    ).toBeDefined();
  });

  it('says so when the message being answered is deleted, and keeps what was written', async () => {
    const {user} = renderConversation();
    const [theirs] = await messageItems();
    await user.click(within(theirs!).getByRole('button', {name: 'Actions for the message by Theo Mensah'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Reply'}));
    await waitFor(() => expect(document.activeElement).toBe(composer()));
    await user.type(composer(), 'Yes please');
    const socket = latestSocket();
    socket.ready();

    socket.send('message.deleted', {
      conversationId: directFixture().id,
      messageId: messageId(1),
      deletedAt: messageTime(9),
      removedByModerator: false
    });

    await waitFor(() =>
      expect(lastAnnouncement()).toBe('The message you were replying to was deleted.')
    );
    expect(screen.queryByText('Replying to Theo Mensah')).toBeNull();
    expect(composer().value).toBe('Yes please');
  });

  it('says nothing more when the reader deletes the message they were answering', async () => {
    const {user} = renderConversation(thread(), {[DELETE]: () => noContent()});
    const [, own] = await messageItems();
    await user.click(within(own!).getByRole('button', {name: 'Actions for your message'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Reply'}));
    await waitFor(() => expect(screen.getByText('Replying to yourself')).toBeDefined());

    await user.click(within(own!).getByRole('button', {name: 'Actions for your message'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Delete…'}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Delete message?'});
    await user.click(within(dialog).getByRole('button', {name: 'Delete'}));

    await waitFor(() => expect(screen.queryByText('Replying to yourself')).toBeNull());
    await waitFor(() => expect(lastAnnouncement()).toBe('Message deleted'));
  });

  it('stops looking for a quoted message once the reader leaves the conversation', async () => {
    // Older pages answer only when let go, and each says there are more.
    const held: (() => void)[] = [];
    const reply = messageFixture(5, {
      body: 'Still on?',
      replyTo: {state: 'visible', id: messageId(1), author: summaryOf(member), excerpt: 'Lunch?', attachmentCount: 0}
    });
    const {user, api, router} = renderConversation([reply], {
      [MESSAGES]: ({url}) =>
        url.searchParams.has('before')
          ? new Promise<Response>(resolve => {
              held.push(() => resolve(json(messagesPageFixture([], messageId(0)))));
            })
          : json(messagesPageFixture([reply], messageId(5))),
      'GET /api/v1/conversations': () => json({items: [], nextCursor: null})
    });
    const older = () => api.calls(MESSAGES).filter(call => call.url.searchParams.has('before'));
    const [item] = await messageItems();
    const before = older().length;

    await user.click(within(item!).getByRole('button', {name: /^Replying to Theo Mensah/}));
    await waitFor(() => expect(older().length).toBeGreaterThan(before));
    act(() => void router.navigate({to: '/chat'}));
    await waitFor(() => expect(router.state.location.pathname).toBe('/chat'));
    const asked = older().length;
    for (const letGo of held) letGo();

    await new Promise(resolve => setTimeout(resolve, 50));
    expect(older()).toHaveLength(asked);
    expect(screen.queryByText('That message is too far back to show here.')).toBeNull();
  });

  it('cancels the reply with Escape', async () => {
    const {user} = renderConversation();
    const [theirs] = await messageItems();

    await user.click(within(theirs!).getByRole('button', {name: 'Actions for the message by Theo Mensah'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Reply'}));
    await waitFor(() => expect(document.activeElement).toBe(composer()));
    await user.keyboard('{Escape}');

    expect(screen.queryByText('Replying to Theo Mensah')).toBeNull();
  });
});

describe('editing', () => {
  it('edits the reader’s message in the composer, and marks it "Edited"', async () => {
    const {user, api} = renderConversation(thread(), {
      [EDIT]: ({body}: MockRequest) =>
        json({
          ...thread()[1]!,
          body: (body as {body: string}).body,
          editedAt: new Date().toISOString()
        })
    });
    const [, own] = await messageItems();

    await user.click(within(own!).getByRole('button', {name: 'Actions for your message'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Edit'}));

    expect(screen.getByText('Editing message')).toBeDefined();
    await waitFor(() => expect(composer().value).toBe('Sounds *good*'));
    await user.clear(composer());
    await user.type(composer(), 'Sounds great');
    await user.click(screen.getByRole('button', {name: 'Save'}));

    await waitFor(() => expect(api.calls(EDIT)).toHaveLength(1));
    expect(api.calls(EDIT)[0]?.body).toEqual({body: 'Sounds great'});
    await waitFor(() => expect(screen.queryByText('Editing message')).toBeNull());
    const [, edited] = await messageItems();
    expect(within(edited!).getByText('Sounds great')).toBeDefined();
    expect(within(edited!).getByText('Edited')).toBeDefined();
    expect(composer().value).toBe('');
  });

  it('keeps editing, and says why, when the server refuses', async () => {
    const {user} = renderConversation(thread(), {
      [EDIT]: () =>
        problem(403, 'forbidden', {detail: 'Messages can be edited for 24 hours after they’re sent.'})
    });
    const [, own] = await messageItems();

    await user.click(within(own!).getByRole('button', {name: 'Actions for your message'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Edit'}));
    await user.type(composer(), '!{Enter}');

    expect(
      await screen.findByText(
        'Your edit wasn’t saved. Messages can be edited for 24 hours after they’re sent.'
      )
    ).toBeDefined();
    expect(screen.getByText('Editing message')).toBeDefined();
    expect(composer().value).toBe('Sounds *good*!');
  });

  it('offers no edit past 24 hours, and leaves the same text without asking the server', async () => {
    const old = messageFixture(2, {
      author: summaryOf(owner),
      body: 'Old',
      createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()
    });
    const {user, api} = renderConversation([thread()[0]!, old, {...thread()[1]!, id: messageId(3)}]);
    const [, oldItem, recent] = await messageItems();

    await user.click(within(oldItem!).getByRole('button', {name: 'Actions for your message'}));
    expect(screen.queryByRole('menuitem', {name: 'Edit'})).toBeNull();
    await user.keyboard('{Escape}');

    await user.click(within(recent!).getByRole('button', {name: 'Actions for your message'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Edit'}));
    await user.click(screen.getByRole('button', {name: 'Save'}));

    await waitFor(() => expect(screen.queryByText('Editing message')).toBeNull());
    expect(api.calls(EDIT)).toHaveLength(0);
  });
});

describe('leaving an unsaved edit', () => {
  const question = () => screen.queryByRole('alertdialog', {name: 'Discard changes?'});

  /** Starts editing the reader's message 2. */
  async function editOwn(user: ReturnType<typeof renderConversation>['user']) {
    const [, own] = await messageItems();
    await user.click(within(own!).getByRole('button', {name: 'Actions for your message'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Edit'}));
    await waitFor(() => expect(composer().value).toBe('Sounds *good*'));
  }

  async function goToList(user: ReturnType<typeof renderConversation>['user']) {
    const breadcrumbs = await screen.findByRole('navigation', {name: 'Breadcrumbs'});
    await user.click(within(breadcrumbs).getAllByRole('link', {name: 'Chat'})[0]!);
  }

  it('asks "Discard changes?": Stay keeps the edit, Leave drops it and goes', async () => {
    const {user, router} = renderConversation(thread(), {
      'GET /api/v1/conversations': () => json({items: [], nextCursor: null})
    });
    await editOwn(user);
    await user.type(composer(), '!');

    await goToList(user);
    const asked = await screen.findByRole('alertdialog', {name: 'Discard changes?'});
    expect(asked.textContent).toContain(
      'Your edit to this message hasn’t been saved. If you leave now, it’ll be discarded.'
    );
    await user.click(within(asked).getByRole('button', {name: 'Stay'}));

    await waitFor(() => expect(question()).toBeNull());
    expect(router.state.location.pathname).toMatch(/^\/chat\/./);
    expect(screen.getByText('Editing message')).toBeDefined();
    expect(composer().value).toBe('Sounds *good*!');

    await goToList(user);
    await user.click(
      within(await screen.findByRole('alertdialog', {name: 'Discard changes?'})).getByRole(
        'button',
        {name: 'Leave'}
      )
    );
    await waitFor(() => expect(router.state.location.pathname).toBe('/chat'));
  });

  it('lets the reader go without asking when the edit changes nothing', async () => {
    const {user, router} = renderConversation(thread(), {
      'GET /api/v1/conversations': () => json({items: [], nextCursor: null})
    });
    await editOwn(user);

    await goToList(user);

    await waitFor(() => expect(router.state.location.pathname).toBe('/chat'));
    expect(question()).toBeNull();
  });
});

describe('deleting', () => {
  it('asks first, then leaves "You deleted this message" in its place', async () => {
    const {user, api} = renderConversation(thread(), {[DELETE]: () => noContent()});
    const [, own] = await messageItems();

    await user.click(within(own!).getByRole('button', {name: 'Actions for your message'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Delete…'}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Delete message?'});
    await user.click(within(dialog).getByRole('button', {name: 'Delete'}));

    const [, deleted] = await messageItems();
    await waitFor(() => expect(within(deleted!).getByText('You deleted this message')).toBeDefined());
    await waitFor(() => expect(api.calls(DELETE)).toHaveLength(1));
    expect(api.calls(DELETE)[0]?.params).toMatchObject({messageId: messageId(2)});
  });

  it('brings the message back, and says why, when the server refuses', async () => {
    const {user} = renderConversation(thread(), {[DELETE]: () => problem(503, 'busy')});
    const [, own] = await messageItems();

    await user.click(within(own!).getByRole('button', {name: 'Actions for your message'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Delete…'}));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Delete'})
    );

    expect(await screen.findByText(/^The message wasn’t deleted\./)).toBeDefined();
    const [, restored] = await messageItems();
    expect(within(restored!).getByText('good')).toBeDefined();
  });
});

describe('the rest of the menu', () => {
  it('copies a message’s text', async () => {
    const {user} = renderConversation();
    const [theirs] = await messageItems();

    await user.click(within(theirs!).getByRole('button', {name: 'Actions for the message by Theo Mensah'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Copy text'}));

    expect(await screen.findByText('Text copied')).toBeDefined();
    // user-event's stand-in for the clipboard.
    expect(await navigator.clipboard.readText()).toBe('Lunch at noon?');
  });

  it('reports someone else’s message, and not the reader’s own', async () => {
    const {user} = renderConversation();
    const [theirs, own] = await messageItems();

    await user.click(within(own!).getByRole('button', {name: 'Actions for your message'}));
    expect(screen.queryByRole('menuitem', {name: 'Report…'})).toBeNull();
    await user.keyboard('{Escape}');
    await user.click(within(theirs!).getByRole('button', {name: 'Actions for the message by Theo Mensah'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Report…'}));

    expect(await screen.findByRole('dialog', {name: 'Report this message?'})).toBeDefined();
  });

  it('offers only what can be done where the reader can’t send', async () => {
    const {user} = renderConversation(
      thread(),
      {},
      directFixture(1, {
        viewer: {canSend: false, canRename: false, canManageMembers: false, canLeave: false, history: 'from_start'}
      })
    );
    const [theirs, own] = await messageItems();

    await user.click(within(own!).getByRole('button', {name: 'Actions for your message'}));
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Delete…', 'Copy text']);
    await user.keyboard('{Escape}');
    expect(within(theirs!).getByRole('radio', {name: 'Like, 2 people'})).toHaveProperty('disabled', true);
  });
});

describe('the keyboard', () => {
  it('skips past the messages to the message box', async () => {
    const {user} = renderConversation();
    await region();

    await user.click(screen.getByRole('link', {name: 'Skip to message box'}));

    expect(document.activeElement).toBe(composer());
  });
});
