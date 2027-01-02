import {
  CHAT_LIMITS,
  type ChatHistory,
  type Conversation,
  type ConversationMember,
  type ConversationMessage
} from '@beacon/core';
import type {QueryClient} from '@tanstack/react-query';
import {act, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {chatKeys} from '../lib/chat';
import {
  admin,
  directFixture,
  groupChatFixture,
  member,
  memberOf,
  messageFixture,
  messagesPageFixture,
  owner
} from '../test/chatFixtures';
import {latestSocket} from '../test/fakeWebSocket';
import {colleagues, summaryOf} from '../test/fixtures';
import {json, type MockRoutes, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

// Adding people to a group chat, with the choice to share its history (Bellatrix), from the
// conversation page's More actions.

const CONVERSATION = 'GET /api/v1/conversations/:id';
const MESSAGES = 'GET /api/v1/conversations/:id/messages';
const SEND = 'POST /api/v1/conversations/:id/messages';
const MEMBERS = 'GET /api/v1/conversations/:id/members';
const ADD = 'POST /api/v1/conversations/:id/members';
const DIRECTORY = 'GET /api/v1/users';

const [ada, bo] = colleagues(2);

/** The directory: the group's people, and two colleagues who aren't in it. */
const directory: MockRoutes = {
  [DIRECTORY]: ({url}) => {
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    const everyone = [summaryOf(owner), summaryOf(admin), summaryOf(member), ada!, bo!];
    return json({
      items: everyone.filter(person => person.displayName.toLowerCase().includes(q)),
      nextCursor: null
    });
  }
};

/** Design team's people, as the server lists them. */
const designTeam: ConversationMember[] = [
  memberOf(owner, {role: 'admin'}),
  memberOf(admin),
  memberOf(member)
];

/**
 * The conversation's page. Adding people answers everyone in it (once `addAnswered` settles, when
 * given), the newcomers with `history` and added by the reader, and from then on the server lists
 * them too.
 */
function renderGroup(
  conversation: Conversation = groupChatFixture(),
  {
    history = 'since_joining',
    routes = {},
    addAnswered
  }: {history?: ChatHistory; routes?: MockRoutes; addAnswered?: Promise<unknown>} = {}
) {
  let people = designTeam;
  return renderApp(`/chat/${conversation.id}`, {
    routes: {
      [CONVERSATION]: () => json(conversation),
      [MESSAGES]: () => json(messagesPageFixture([])),
      'POST /api/v1/conversations/:id/read': () => json({notifications: 0, chat: 0}),
      'GET /api/v1/me/unread-counts': () => json({notifications: 0, chat: 0}),
      [MEMBERS]: () => json({items: people}),
      [ADD]: async ({body}) => {
        await addAnswered;
        const {userIds} = body as {userIds: string[]};
        people = [
          ...people,
          ...[ada!, bo!]
            .filter(person => userIds.includes(person.id))
            .map(person => memberOf(person, {history, addedBy: summaryOf(owner)}))
        ];
        return json({items: people});
      },
      ...directory,
      ...routes
    }
  });
}

type User = ReturnType<typeof renderGroup>['user'];

const moreActions = () => screen.getByRole('button', {name: 'More actions'});

/** The dialog as it is now: S2 may render it afresh. */
const dialog = () => screen.getByRole('dialog', {name: 'Add people to Design team'});

const matches = () => within(dialog()).getByRole('grid', {name: 'Matching people'});

async function openDialog(user: User) {
  await user.click(await screen.findByRole('button', {name: 'More actions'}));
  await user.click(await screen.findByRole('menuitem', {name: 'Add people…'}));
  await screen.findByRole('dialog', {name: 'Add people to Design team'});
}

async function choose(user: User, typed: string, name: string) {
  await user.type(within(dialog()).getByRole('searchbox', {name: 'Find people'}), typed);
  const row = await within(matches()).findByRole('row', {name: new RegExp(`^${name}`)});
  await user.click(within(row).getByText(name));
}

describe('adding people to a group chat', () => {
  it('is offered to the group’s admins, after People', async () => {
    const {user} = renderGroup();

    await user.click(await screen.findByRole('button', {name: 'More actions'}));

    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      'People',
      'Add people…',
      'Leave conversation…'
    ]);
  });

  it('isn’t offered to members who aren’t admins', async () => {
    const group = groupChatFixture(2, {
      viewer: {
        canSend: true,
        canRename: false,
        canManageMembers: false,
        canLeave: true,
        history: 'from_start'
      }
    });
    const {user} = renderGroup(group);

    await user.click(await screen.findByRole('button', {name: 'More actions'}));
    expect(await screen.findByRole('menuitem', {name: 'People'})).toBeDefined();
    expect(screen.queryByRole('menuitem', {name: 'Add people…'})).toBeNull();
  });

  it('isn’t offered in a one-to-one', async () => {
    const direct = directFixture(1, {
      viewer: {...directFixture().viewer, canManageMembers: true}
    });
    const {user} = renderGroup(direct);

    await user.click(await screen.findByRole('button', {name: 'More actions'}));
    expect(await screen.findByRole('menuitem', {name: 'View profile'})).toBeDefined();
    expect(screen.queryByRole('menuitem', {name: 'Add people…'})).toBeNull();
  });

  it('starts in the search field, and offers only people who aren’t in it yet', async () => {
    // Colleague 102 is in it, though not among the few people the conversation names. The
    // directory answers everyone, the reader included, whatever is typed.
    const cy = colleagues(3)[2]!;
    const everyone = [summaryOf(owner), summaryOf(admin), summaryOf(member), ada!, bo!, cy];
    const {user} = renderGroup(groupChatFixture(), {
      routes: {
        [MEMBERS]: () => json({items: [...designTeam, memberOf(cy)]}),
        [DIRECTORY]: () => json({items: everyone, nextCursor: null})
      }
    });

    await openDialog(user);

    const field = within(dialog()).getByRole('searchbox', {name: 'Find people'});
    expect(document.activeElement).toBe(field);
    const offered = () => within(matches()).queryAllByRole('row').map(row => row.textContent);
    await user.type(field, 'o');
    // Not the reader, the people the conversation names, nor Colleague 102.
    await waitFor(() =>
      expect(offered()).toEqual([
        expect.stringMatching(/^Colleague 100/),
        expect.stringMatching(/^Colleague 101/)
      ])
    );
  });

  it('asks about the chat’s history, only new messages chosen to start with', async () => {
    const {user} = renderGroup();

    await openDialog(user);

    const history = within(dialog()).getByRole('radiogroup', {
      name: 'Chat history',
      description: 'Everyone in this conversation can see which you chose.'
    });
    // Each option is read with what it means.
    const newOnly = within(history).getByRole('radio', {
      name: 'Only new messages',
      // …and then the group's help.
      description: /^They can read messages sent from now on\. Everyone in this conversation/
    });
    const share = within(history).getByRole('radio', {
      name: 'Share the chat’s history',
      description: /^They can also read earlier messages, as far back as you can\./
    });
    expect((newOnly as HTMLInputElement).checked).toBe(true);
    expect((share as HTMLInputElement).checked).toBe(false);
  });

  it('adds people with only new messages, and says so', async () => {
    const {user, api} = renderGroup();

    await openDialog(user);
    await choose(user, 'colleague 100', 'Colleague 100');
    expect(within(dialog()).getByRole('button', {name: 'Add'})).toBeDefined();
    await choose(user, 'colleague 101', 'Colleague 101');
    await user.click(within(dialog()).getByRole('button', {name: 'Add 2 people'}));

    expect(await screen.findByText('Added 2 people to Design team.')).toBeDefined();
    expect(api.calls(ADD)[0]?.body).toEqual({userIds: [ada!.id, bo!.id], shareHistory: false});
    await waitFor(() =>
      expect(screen.queryByRole('dialog', {name: 'Add people to Design team'})).toBeNull()
    );
    // What the server answered is who's in it now; the conversation is loaded again.
    await waitFor(() => expect(api.calls(CONVERSATION).length).toBeGreaterThan(1));
  });

  it('shares the chat’s history when chosen, and says so', async () => {
    const {user, api} = renderGroup(groupChatFixture(), {history: 'shared'});

    await openDialog(user);
    await choose(user, 'colleague 100', 'Colleague 100');
    await user.click(within(dialog()).getByRole('radio', {name: 'Share the chat’s history'}));
    await user.click(within(dialog()).getByRole('button', {name: 'Add'}));

    expect(
      await screen.findByText('Added 1 person to Design team. They can read the chat’s history.')
    ).toBeDefined();
    expect(api.calls(ADD)[0]?.body).toEqual({userIds: [ada!.id], shareHistory: true});
  });

  it('holds what’s chosen still while adding, and says what was sent', async () => {
    let answer: (() => void) | undefined;
    const addAnswered = new Promise(resolve => (answer = () => resolve(undefined)));
    const {user, api} = renderGroup(groupChatFixture(), {history: 'shared', addAnswered});

    await openDialog(user);
    await choose(user, 'colleague 100', 'Colleague 100');
    await user.click(within(dialog()).getByRole('radio', {name: 'Share the chat’s history'}));
    await user.click(within(dialog()).getByRole('button', {name: 'Add'}));
    await waitFor(() => expect(api.calls(ADD)).toHaveLength(1));

    // Nothing can change what's being sent until the server answers.
    const field = within(dialog()).getByRole('searchbox', {name: 'Find people'});
    expect(field.hasAttribute('disabled')).toBe(true);
    const newOnly = within(dialog()).getByRole('radio', {name: 'Only new messages'});
    expect(newOnly.hasAttribute('disabled')).toBe(true);
    await user.click(newOnly);
    expect((newOnly as HTMLInputElement).checked).toBe(false);
    const chosen = within(dialog()).getByRole('row', {name: 'Colleague 100'});
    expect(chosen.getAttribute('aria-disabled')).toBe('true');
    await user.click(within(chosen).getByRole('button'));
    expect(within(dialog()).getByRole('row', {name: 'Colleague 100'})).toBeDefined();
    act(() => answer?.());

    expect(
      await screen.findByText('Added 1 person to Design team. They can read the chat’s history.')
    ).toBeDefined();
    expect(api.calls(ADD)).toHaveLength(1);
    expect(api.calls(ADD)[0]?.body).toEqual({userIds: [ada!.id], shareHistory: true});
  });

  it('says who was already in it: someone else added them meanwhile', async () => {
    // Priya added Colleague 100 just before: the server skips her.
    const {user} = renderGroup(groupChatFixture(), {
      routes: {
        [ADD]: () =>
          json({
            items: [
              ...designTeam,
              memberOf(ada!, {history: 'since_joining', addedBy: summaryOf(admin)}),
              memberOf(bo!, {history: 'since_joining', addedBy: summaryOf(owner)})
            ]
          })
      }
    });

    await openDialog(user);
    await choose(user, 'colleague 100', 'Colleague 100');
    await choose(user, 'colleague 101', 'Colleague 101');
    await user.click(within(dialog()).getByRole('button', {name: 'Add 2 people'}));

    expect(
      await screen.findByText('Added 1 person to Design team. 1 was already in it.')
    ).toBeDefined();
  });

  it('says when everyone chosen was already in it', async () => {
    const {user} = renderGroup(groupChatFixture(), {
      routes: {
        [ADD]: () =>
          json({
            items: [...designTeam, memberOf(ada!, {history: 'shared', addedBy: summaryOf(admin)})]
          })
      }
    });

    await openDialog(user);
    await choose(user, 'colleague 100', 'Colleague 100');
    await user.click(within(dialog()).getByRole('radio', {name: 'Share the chat’s history'}));
    await user.click(within(dialog()).getByRole('button', {name: 'Add'}));

    expect(await screen.findByText('Everyone you chose was already in Design team.')).toBeDefined();
  });

  it('says when who’s in it couldn’t be loaded, and counts only the people it adds', async () => {
    // Colleague 100 has been in it all along, but isn't among the people the conversation names.
    const everyone = [...designTeam, memberOf(ada!)];
    let membersLoad = 0;
    const {user, api} = renderGroup(groupChatFixture(), {
      routes: {
        [MEMBERS]: () =>
          membersLoad++ === 0 ? problem(500, 'busy') : json({items: everyone}),
        [ADD]: () =>
          json({
            items: [...everyone, memberOf(bo!, {history: 'since_joining', addedBy: summaryOf(owner)})]
          })
      }
    });

    await openDialog(user);

    const alert = await within(dialog()).findByText(
      'The people in this conversation couldn’t be loaded'
    );
    expect(alert.closest('[role="alert"]')?.textContent).toContain(
      'Some of the people offered may be in it already.'
    );
    // The search field keeps focus: the alert doesn't take it.
    expect(document.activeElement).toBe(
      within(dialog()).getByRole('searchbox', {name: 'Find people'})
    );
    await choose(user, 'colleague 100', 'Colleague 100');
    await choose(user, 'colleague 101', 'Colleague 101');
    await user.click(within(dialog()).getByRole('button', {name: 'Add 2 people'}));

    expect(
      await screen.findByText('Added 1 person to Design team. 1 was already in it.')
    ).toBeDefined();
    expect(api.calls(ADD)[0]?.body).toEqual({userIds: [ada!.id, bo!.id], shareHistory: false});
  });

  it('loads who’s in it again when asked', async () => {
    let membersLoad = 0;
    const {user} = renderGroup(groupChatFixture(), {
      routes: {
        [MEMBERS]: () =>
          membersLoad++ === 0 ? problem(500, 'busy') : json({items: designTeam})
      }
    });

    await openDialog(user);
    await within(dialog()).findByText('The people in this conversation couldn’t be loaded');
    await user.click(within(dialog()).getByRole('button', {name: 'Try again'}));

    await waitFor(() =>
      expect(
        within(dialog()).queryByText('The people in this conversation couldn’t be loaded')
      ).toBeNull()
    );
  });

  it('shows the people added, and the choice, in People straight away', async () => {
    const {user} = renderGroup(groupChatFixture(), {history: 'shared'});

    await openDialog(user);
    await choose(user, 'colleague 100', 'Colleague 100');
    await user.click(within(dialog()).getByRole('radio', {name: 'Share the chat’s history'}));
    await user.click(within(dialog()).getByRole('button', {name: 'Add'}));
    await screen.findByText(/^Added 1 person to Design team\./);
    await waitFor(() => expect(document.activeElement).toBe(moreActions()));
    await user.click(moreActions());
    await user.click(await screen.findByRole('menuitem', {name: 'People'}));

    const people = await screen.findByRole('grid', {name: 'People in this conversation'});
    expect(
      await within(people).findByRole('row', {name: /Colleague 100/})
    ).toHaveProperty(
      'textContent',
      expect.stringContaining('Analyst · Finance · Added by you · Chat history shared')
    );
  });

  it('doesn’t ask about a history there isn’t, and shares nothing', async () => {
    const empty = groupChatFixture(2, {lastMessage: null});
    const {user, api} = renderGroup(empty);

    await openDialog(user);
    expect(within(dialog()).queryByRole('radiogroup', {name: 'Chat history'})).toBeNull();
    await choose(user, 'colleague 100', 'Colleague 100');
    await user.click(within(dialog()).getByRole('button', {name: 'Add'}));

    expect(await screen.findByText('Added 1 person to Design team.')).toBeDefined();
    expect(api.calls(ADD)[0]?.body).toEqual({userIds: [ada!.id]});
  });

  describe('in a group chat that was empty when its page opened', () => {
    const empty = () => groupChatFixture(2, {lastMessage: null, lastReadMessageId: null});
    const thread = () => screen.getByRole('region', {name: 'Messages in Design team'});

    /** The conversation's last message, as the page has it. */
    const lastMessageOf = (queryClient: QueryClient) =>
      queryClient.getQueryData<Conversation>(chatKeys.conversation(empty().id))?.lastMessage;

    /**
     * The server's messages, as they're written. Its conversation stays as it was loaded: even
     * loaded again as the dialog opens, it needn't say yet what the thread shows (it may have
     * answered first), so the thread's messages count too.
     */
    function renderEmpty() {
      const written: ConversationMessage[] = [];
      const rendered = renderGroup(empty(), {
        history: 'shared',
        routes: {
          [MESSAGES]: () => json(messagesPageFixture(written)),
          [SEND]: ({body}) => {
            const message = messageFixture(3, {
              conversationId: empty().id,
              author: summaryOf(owner),
              body: (body as {body: string}).body
            });
            written.push(message);
            return json(message, {status: 201});
          }
        }
      });
      return {...rendered, written};
    }

    it('asks about the history once someone has written in it', async () => {
      const {user, queryClient, written} = renderEmpty();
      await screen.findByRole('region', {name: 'Messages in Design team'});
      const socket = latestSocket();
      socket.ready();
      const message = messageFixture(3, {conversationId: empty().id, body: 'Hello all'});
      written.push(message);

      socket.send('message.created', {conversationId: empty().id, message});
      await within(thread()).findByText('Hello all');
      expect(lastMessageOf(queryClient)).not.toBeNull();
      await openDialog(user);

      expect(within(dialog()).getByRole('radiogroup', {name: 'Chat history'})).toBeDefined();
      await waitFor(() => expect(lastMessageOf(queryClient)).toBeNull());
      expect(within(dialog()).getByRole('radiogroup', {name: 'Chat history'})).toBeDefined();
    });

    it('asks about the history once the reader has written in it', async () => {
      const {user, api, queryClient} = renderEmpty();

      await user.type(await screen.findByRole('textbox', {name: 'Message Design team'}), 'Hi');
      await user.keyboard('{Enter}');
      // The thread comes with the messages, after the composer: it may not be there yet.
      await within(await screen.findByRole('region', {name: 'Messages in Design team'})).findByText(
        'Sent'
      );
      expect(lastMessageOf(queryClient)).not.toBeNull();
      await openDialog(user);

      expect(within(dialog()).getByRole('radiogroup', {name: 'Chat history'})).toBeDefined();
      await waitFor(() => expect(lastMessageOf(queryClient)).toBeNull());
      await choose(user, 'colleague 100', 'Colleague 100');
      await user.click(within(dialog()).getByRole('radio', {name: 'Share the chat’s history'}));
      await user.click(within(dialog()).getByRole('button', {name: 'Add'}));
      await screen.findByText(/^Added 1 person to Design team\./);
      expect(api.calls(ADD)[0]?.body).toEqual({userIds: [ada!.id], shareHistory: true});
    });

    it('asks about the history when the server has messages the page hadn’t heard of', async () => {
      // Someone wrote while this tab wasn't listening: the conversation, loaded again as the
      // dialog opens, says so.
      let hasMessages = false;
      const {user} = renderGroup(empty(), {
        routes: {[CONVERSATION]: () => json(hasMessages ? groupChatFixture() : empty())}
      });
      await screen.findByRole('region', {name: 'Messages in Design team'});
      hasMessages = true;

      await openDialog(user);

      expect(
        await within(dialog()).findByRole('radiogroup', {name: 'Chat history'})
      ).toBeDefined();
    });
  });

  it('makes room only for as many people as the group has left', async () => {
    // Until the people in it load, the conversation's count says how many there are.
    const nearlyFull = groupChatFixture(2, {memberCount: CHAT_LIMITS.maxMembers - 1});
    const {user} = renderGroup(nearlyFull, {routes: {[MEMBERS]: () => new Promise(() => {})}});

    await openDialog(user);
    await choose(user, 'colleague 100', 'Colleague 100');

    const field = within(dialog()).getByRole('searchbox', {name: 'Find people'});
    expect(field.hasAttribute('disabled')).toBe(true);
    expect(
      within(dialog()).getByText(`A group chat can have up to ${CHAT_LIMITS.maxMembers} people.`)
    ).toBeDefined();
  });

  it('counts the people in it as loaded, when the conversation’s count is behind', async () => {
    // The conversation still says 3 people; 249 are in it by now.
    const crowd = colleagues(CHAT_LIMITS.maxMembers - 1 - designTeam.length, 200).map(person =>
      memberOf(person)
    );
    const {user} = renderGroup(groupChatFixture(), {
      routes: {[MEMBERS]: () => json({items: [...designTeam, ...crowd]})}
    });

    await openDialog(user);
    await choose(user, 'colleague 100', 'Colleague 100');

    const field = within(dialog()).getByRole('searchbox', {name: 'Find people'});
    expect(field.hasAttribute('disabled')).toBe(true);
    expect(
      within(dialog()).getByText(`A group chat can have up to ${CHAT_LIMITS.maxMembers} people.`)
    ).toBeDefined();
  });

  it('isn’t available in a group chat that’s full, and says why', async () => {
    const full = groupChatFixture(2, {memberCount: CHAT_LIMITS.maxMembers});
    const {user} = renderGroup(full);

    await user.click(await screen.findByRole('button', {name: 'More actions'}));

    const item = await screen.findByRole('menuitem', {
      name: 'Add people…',
      description: `A group chat can have up to ${CHAT_LIMITS.maxMembers} people.`
    });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    await user.click(item);
    expect(screen.queryByRole('dialog', {name: 'Add people to Design team'})).toBeNull();
  });

  it('says why people couldn’t be added, and stays open', async () => {
    const {user} = renderGroup(groupChatFixture(), {
      routes: {
        [ADD]: () =>
          problem(422, 'validation_failed', {
            errors: [
              {
                field: 'userIds',
                message: 'Some of these people don’t exist or their accounts are deactivated.'
              }
            ]
          })
      }
    });

    await openDialog(user);
    await choose(user, 'colleague 100', 'Colleague 100');
    await user.click(within(dialog()).getByRole('button', {name: 'Add'}));

    const reason = await within(dialog()).findByText(
      'Some of these people don’t exist or their accounts are deactivated.'
    );
    // The alert takes focus, so screen readers hear it.
    await waitFor(() =>
      expect(reason.closest('[role="alert"]')?.contains(document.activeElement)).toBe(true)
    );
    expect(within(dialog()).getByRole('row', {name: 'Colleague 100'})).toBeDefined();
  });

  it('says when the reader is no longer one of its admins', async () => {
    const {user} = renderGroup(groupChatFixture(), {
      routes: {[ADD]: () => problem(403, 'forbidden')}
    });

    await openDialog(user);
    await choose(user, 'colleague 100', 'Colleague 100');
    await user.click(within(dialog()).getByRole('button', {name: 'Add'}));

    expect(
      await within(dialog()).findByText('Only this group chat’s admins can add people to it.')
    ).toBeDefined();
  });

  it('works from the keyboard, and gives focus back to More actions', async () => {
    const {user, api} = renderGroup(groupChatFixture(), {history: 'shared'});

    await screen.findByRole('button', {name: 'More actions'});
    moreActions().focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('menu');
    await user.keyboard('{ArrowDown}{Enter}');
    await screen.findByRole('dialog', {name: 'Add people to Design team'});
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(dialog()).getByRole('searchbox', {name: 'Find people'})
      )
    );

    await user.keyboard('colleague 100');
    await within(matches()).findByRole('row', {name: /Colleague 100/});
    await user.keyboard('{Enter}');
    // Tab on to the choice: past the matches and the chosen person.
    const newOnly = within(dialog()).getByRole('radio', {name: 'Only new messages'});
    for (let presses = 0; presses < 5 && document.activeElement !== newOnly; presses++) {
      await user.tab();
    }
    expect(document.activeElement).toBe(newOnly);
    await user.keyboard('{ArrowDown}');
    expect(
      (within(dialog()).getByRole('radio', {name: 'Share the chat’s history'}) as HTMLInputElement)
        .checked
    ).toBe(true);
    await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(within(dialog()).getByRole('button', {name: 'Add'}));
    await user.keyboard('{Enter}');

    await screen.findByText(/^Added 1 person to Design team\./);
    expect(api.calls(ADD)[0]?.body).toEqual({userIds: [ada!.id], shareHistory: true});
    await waitFor(() => expect(document.activeElement).toBe(moreActions()));
  });

  it('closes with Escape, adding no one', async () => {
    const {user, api} = renderGroup();

    await openDialog(user);
    await user.keyboard('{Escape}');

    await waitFor(() =>
      expect(screen.queryByRole('dialog', {name: 'Add people to Design team'})).toBeNull()
    );
    await waitFor(() => expect(document.activeElement).toBe(moreActions()));
    expect(api.calls(ADD)).toEqual([]);
  });
});
