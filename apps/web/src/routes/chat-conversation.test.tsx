import {type Conversation, type ConversationMessage, IDEMPOTENCY_KEY_HEADER} from '@beacon/core';
import {initialsHueFor} from '@beacon/tokens';
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import {beforeEach, describe, expect, it} from 'vitest';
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
import {sessionQueryKey} from '../lib/session';
import {latestSocket} from '../test/fakeWebSocket';
import {colleagues, summaryOf} from '../test/fixtures';
import {lastAnnouncement} from '../test/announcements';
import {
  fileFixture,
  imageFixture,
  localFile,
  mediaId,
  stubObjectUrls,
  uploadOf
} from '../test/mediaFixtures';
import {type MockXhr, mockXhr} from '../test/mockXhr';
import {
  json,
  type MockRequest,
  type MockRoutes,
  noContent,
  personPhoto,
  problem,
  withPhoto
} from '../test/mockApi';
import {loadLightbox} from '../posts/media/loadLightbox';
import {renderApp} from '../test/renderApp';
import {setScreenWidth} from '../test/screenWidth';

// The image viewer loads in a chunk of its own the first time an image is opened. On a busy
// machine that first load can take longer than a test's one-second wait for the viewer (over ten
// seconds once, in PostMedia's tests), so it loads here, before any test. Lightbox.load.test.tsx
// tests the loading itself.
await loadLightbox();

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

  it('shows a message’s images in a grid that opens the viewer, and its files as rows', async () => {
    const {user} = renderConversation(directFixture(), [
      messageFixture(1, {
        body: '',
        attachments: [
          imageFixture(1, {altText: 'The new office'}),
          imageFixture(2),
          fileFixture(3, {name: 'Floor plan <b>v2</b>.pdf'})
        ]
      }),
      messageFixture(2, {body: 'Plans attached', attachments: [fileFixture(4)]})
    ]);

    const region = await screen.findByRole('region', {name: 'Messages in Theo Mensah'});
    // The messages, not the rows of files inside them.
    const [photos, captioned] = region.querySelectorAll<HTMLElement>('ol > li');
    const grid = within(photos!).getByRole('group', {name: '2 images'});
    // Described images are named by their descriptions; the rest by their place, as in posts.
    expect(
      within(grid)
        .getAllByRole('button')
        .map(button => button.getAttribute('aria-label'))
    ).toEqual(['The new office', 'Image 2 of 2']);
    const files = within(photos!).getByRole('list', {name: '1 file'});
    expect(within(files).getByRole('link').getAttribute('aria-label')).toBe(
      'Download Floor plan <b>v2</b>.pdf, 2.4 MB'
    );
    // A name is text, never markup.
    expect(region.querySelector('b')).toBeNull();
    expect(within(captioned!).getByText('Plans attached')).toBeDefined();
    expect(within(captioned!).getByRole('list', {name: '1 file'})).toBeDefined();

    await user.click(within(grid).getByRole('button', {name: 'The new office'}));
    const viewer = await screen.findByRole('dialog', {name: 'Image viewer'});
    expect(within(viewer).getByRole('img').getAttribute('alt')).toBe('The new office');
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
        viewer: {
          canSend: false,
          canRename: false,
          canManageMembers: false,
          canLeave: false,
          history: 'from_start'
        }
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

  it('discards a message that wasn’t sent, saying so, with focus back on the messages', async () => {
    const {user, api} = renderConversation(directFixture(), [messageFixture(1)], {
      [SEND]: () => problem(503, 'busy')
    });

    await user.type(await screen.findByRole('textbox', {name: 'Message Theo Mensah'}), 'Hello');
    await user.keyboard('{Enter}');
    expect(await within(thread()).findByText('Not sent')).toBeDefined();
    await user.click(within(thread()).getByRole('button', {name: 'Discard'}));

    await waitFor(() => expect(within(thread()).queryByText('Hello')).toBeNull());
    expect(within(thread()).queryByText('Not sent')).toBeNull();
    expect(within(thread()).getAllByRole('listitem')).toHaveLength(1);
    expect(document.activeElement).toBe(thread());
    await waitFor(() => expect(lastAnnouncement()).toBe('Message discarded.'));
    expect(api.calls(SEND)).toHaveLength(1);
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

describe('attaching to a message', () => {
  let xhr: MockXhr;
  beforeEach(() => {
    xhr = mockXhr();
    stubObjectUrls();
  });

  /** The composer's file picker, behind the attach button. */
  function filePicker(): HTMLInputElement {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error('No file picker');
    return input;
  }

  const sendButton = () => screen.getByRole<HTMLButtonElement>('button', {name: 'Send'});
  const tray = () => screen.getByRole('list', {name: 'Attachments'});
  const uploading = 'You can send once your files have uploaded.';

  /** The server's answer to a send: message `n` from the reader, with what was sent. */
  const sentWith =
    (n: number, uploads: ReturnType<typeof uploadOf>[]) =>
    ({body}: MockRequest) => {
      const request = body as {body: string; attachments?: {id: string; altText?: string}[]};
      const attachments = (request.attachments ?? []).map(input => ({
        ...uploads.find(upload => upload.id === input.id)!,
        altText: input.altText ?? ''
      }));
      return json(
        messageFixture(n, {author: summaryOf(owner), body: request.body, attachments}),
        {status: 201}
      );
    };

  it('uploads picked files, then sends them, described, with no text, showing them at once', async () => {
    const photo = localFile('beach.jpg', 'image/jpeg', 4000);
    const upload = uploadOf(photo, 1);
    let answer: (() => void) | undefined;
    const {user, api} = renderConversation(directFixture(), [messageFixture(1)], {
      [SEND]: request =>
        new Promise(resolve => {
          answer = () => resolve(sentWith(2, [upload])(request));
        })
    });
    await screen.findByRole('textbox', {name: 'Message Theo Mensah'});

    await user.upload(filePicker(), [photo]);
    expect(within(tray()).getAllByRole('listitem')).toHaveLength(1);
    // The message waits for its files, and says so.
    expect(sendButton().disabled).toBe(true);
    expect(screen.getByText(uploading)).toBeDefined();
    act(() => xhr.latest().respond(201, upload));
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    expect(screen.queryByText(uploading)).toBeNull();

    await user.click(screen.getByRole('button', {name: 'Add description to beach.jpg'}));
    const dialog = await screen.findByRole('dialog', {name: 'Describe this image'});
    await user.type(within(dialog).getByRole('textbox', {name: 'Description'}), 'The beach');
    await user.click(within(dialog).getByRole('button', {name: 'Save'}));
    await user.click(sendButton());

    // On its way, it shows the image, by its description.
    expect(await within(thread()).findByText('Sending…')).toBeDefined();
    expect(within(thread()).getByRole('button', {name: 'The beach'})).toBeDefined();
    expect(screen.queryByRole('list', {name: 'Attachments'})).toBeNull();
    await waitFor(() => expect(answer).toBeDefined());
    act(() => answer?.());
    expect(await within(thread()).findByText('Sent')).toBeDefined();
    expect(api.calls(SEND)[0]?.body).toEqual({
      body: '',
      attachments: [{id: mediaId(1), altText: 'The beach'}]
    });
    expect(within(thread()).getByRole('button', {name: 'The beach'})).toBeDefined();
  });

  it('says why a file wasn’t uploaded, in the server’s words, and holds the message until it’s gone', async () => {
    const {user, api} = renderConversation(directFixture(), [messageFixture(1)], {
      [SEND]: sent(2)
    });
    const field = await screen.findByRole('textbox', {name: 'Message Theo Mensah'});

    await user.upload(filePicker(), [localFile('setup.exe', 'application/x-msdownload')]);
    act(() =>
      xhr.latest().respond(422, {
        type: 'about:blank',
        title: 'Validation failed',
        status: 422,
        code: 'validation_failed',
        errors: [{field: 'file', message: 'This kind of file can’t be uploaded.'}]
      })
    );

    expect(await within(tray()).findByText('This kind of file can’t be uploaded.')).toBeDefined();
    await waitFor(() =>
      expect(lastAnnouncement()).toBe('setup.exe wasn’t uploaded. This kind of file can’t be uploaded.')
    );
    const failed = 'Some files weren’t uploaded. Try them again or remove them.';
    await user.type(field, 'Here it is{Enter}');
    expect(screen.getByText(failed)).toBeDefined();
    expect(sendButton().disabled).toBe(true);
    expect(api.calls(SEND)).toEqual([]);

    await user.click(screen.getByRole('button', {name: 'Remove setup.exe'}));
    // Focus goes back to the field, and the message can go as it is.
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(screen.queryByText(failed)).toBeNull();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(api.calls(SEND)).toHaveLength(1));
    expect(api.calls(SEND)[0]?.body).toEqual({body: 'Here it is'});
  });

  it('takes 10 at most, the most a message can have', async () => {
    renderConversation(directFixture(), []);
    await screen.findByRole('textbox', {name: 'Message Theo Mensah'});
    const files = Array.from({length: 11}, (_, index) =>
      localFile(`photo-${index + 1}.jpg`, 'image/jpeg')
    );

    fireEvent.change(filePicker(), {target: {files}});

    expect(within(tray()).getAllByRole('listitem')).toHaveLength(10);
    expect(screen.getByText('You can attach up to 10 files. 1 wasn’t added.')).toBeDefined();
    const attach = screen.getByRole('button', {name: 'Attach images or files'});
    expect(attach.hasAttribute('disabled')).toBe(true);
  });

  it('says it’s full in a message’s words once it has 10', async () => {
    const {user} = renderConversation(directFixture(), []);
    await screen.findByRole('textbox', {name: 'Message Theo Mensah'});

    await user.upload(
      filePicker(),
      Array.from({length: 10}, (_, index) => localFile(`photo-${index + 1}.jpg`, 'image/jpeg'))
    );

    expect(
      screen.getByText('You’ve attached 10 files, the most a message can have.')
    ).toBeDefined();
  });

  it('takes files dropped on the conversation', async () => {
    renderConversation(directFixture(), [messageFixture(1)]);
    const region = await screen.findByRole('region', {name: 'Messages in Theo Mensah'});
    const photo = localFile('beach.jpg', 'image/jpeg');
    const dataTransfer = {types: ['Files'], files: [photo], dropEffect: 'none'};

    fireEvent.dragEnter(region, {dataTransfer});
    fireEvent.dragOver(region, {dataTransfer});
    expect(dataTransfer.dropEffect).toBe('copy');
    fireEvent.drop(region, {dataTransfer});

    expect(xhr.latest().file?.name).toBe('beach.jpg');
    expect(within(tray()).getAllByRole('listitem')).toHaveLength(1);
  });

  it('ignores files dropped on the image viewer, which opens over the conversation', async () => {
    const {user} = renderConversation(directFixture(), [
      messageFixture(1, {body: '', attachments: [imageFixture(1, {altText: 'The new office'})]})
    ]);
    const region = await screen.findByRole('region', {name: 'Messages in Theo Mensah'});
    await user.click(within(region).getByRole('button', {name: 'The new office'}));
    const viewer = await screen.findByRole('dialog', {name: 'Image viewer'});
    const dataTransfer = {
      types: ['Files'],
      files: [localFile('beach.jpg', 'image/jpeg')],
      dropEffect: ''
    };

    fireEvent.dragEnter(viewer, {dataTransfer});
    fireEvent.dragOver(viewer, {dataTransfer});
    expect(dataTransfer.dropEffect).toBe('none');
    fireEvent.drop(viewer, {dataTransfer});

    expect(xhr.requests).toEqual([]);
    expect(screen.queryByRole('list', {name: 'Attachments'})).toBeNull();
  });

  const DELETE_UPLOAD = 'DELETE /api/v1/uploads/:id';
  const leaveQuestion = () =>
    screen.queryByRole('alertdialog', {name: 'Leave without sending?'});

  /** The breadcrumb back to the list (S2 draws the crumbs twice, once to measure them). */
  async function goToList(user: ReturnType<typeof renderConversation>['user']) {
    const breadcrumbs = await screen.findByRole('navigation', {name: 'Breadcrumbs'});
    await user.click(within(breadcrumbs).getAllByRole('link', {name: 'Chat'})[0]!);
  }

  it('asks before leaving with files attached: staying keeps them, leaving deletes them', async () => {
    const {user, api, router} = renderConversation(directFixture(), [messageFixture(1)], {
      [CONVERSATION]: ({params}) =>
        json(params.id === conversationId(2) ? groupChatFixture(2) : directFixture()),
      [DELETE_UPLOAD]: () => noContent()
    });
    await screen.findByRole('textbox', {name: 'Message Theo Mensah'});
    const photo = localFile('beach.jpg', 'image/jpeg');
    const film = localFile('film.mov', 'video/quicktime');
    await user.upload(filePicker(), [photo, film]);
    act(() => xhr.requests[0]!.respond(201, uploadOf(photo, 1)));
    await screen.findByRole('button', {name: 'Add description to beach.jpg, 1 of 2'});

    await goToList(user);
    const question = await screen.findByRole('alertdialog', {name: 'Leave without sending?'});
    expect(question.textContent).toContain(
      'Your message and its files haven’t been sent. If you leave now, they’ll be discarded.'
    );
    await user.click(within(question).getByRole('button', {name: 'Stay'}));

    await waitFor(() => expect(leaveQuestion()).toBeNull());
    expect(router.state.location.pathname).toBe(`/chat/${conversationId(1)}`);
    // Focus is back where the reader was.
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Chat'));
    expect(within(tray()).getAllByRole('listitem')).toHaveLength(2);
    expect(api.calls(DELETE_UPLOAD)).toEqual([]);
    expect(xhr.requests[1]!.aborted).toBe(false);

    // Another conversation is another page.
    act(() => void router.navigate({to: '/chat/$id', params: {id: conversationId(2)}}));
    await user.click(
      within(await screen.findByRole('alertdialog', {name: 'Leave without sending?'})).getByRole(
        'button',
        {name: 'Leave'}
      )
    );

    expect(await screen.findByRole('heading', {level: 1, name: 'Design team'})).toBeDefined();
    await waitFor(() =>
      expect(api.calls(DELETE_UPLOAD).map(call => call.params.id)).toEqual([mediaId(1)])
    );
    expect(xhr.requests[1]!.aborted).toBe(true);
    expect(screen.queryByRole('list', {name: 'Attachments'})).toBeNull();
  });

  it('lets the reader go without asking when nothing is attached', async () => {
    const {user, router} = renderConversation(directFixture(), [messageFixture(1)], {
      'GET /api/v1/conversations': () => json(conversationsPageFixture([directFixture()]))
    });
    await user.type(await screen.findByRole('textbox', {name: 'Message Theo Mensah'}), 'Hello');

    await goToList(user);

    await waitFor(() => expect(router.state.location.pathname).toBe('/chat'));
    expect(leaveQuestion()).toBeNull();
  });

  it('still deletes its finished uploads when it goes without asking, as the session ends', async () => {
    const {api, user, router, queryClient} = renderConversation(
      directFixture(),
      [messageFixture(1)],
      {[DELETE_UPLOAD]: () => noContent()}
    );
    await screen.findByRole('textbox', {name: 'Message Theo Mensah'});
    const photo = localFile('beach.jpg', 'image/jpeg');
    await user.upload(filePicker(), [photo]);
    act(() => xhr.latest().respond(201, uploadOf(photo, 1)));
    await screen.findByRole('button', {name: 'Add description to beach.jpg'});

    // Revoked from another device: the next look at the session is refused.
    api.setUser(null);
    await act(() => queryClient.refetchQueries({queryKey: sessionQueryKey}));

    expect(await screen.findByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/sign-in');
    expect(leaveQuestion()).toBeNull();
    await waitFor(() =>
      expect(api.calls(DELETE_UPLOAD).map(call => call.params.id)).toEqual([mediaId(1)])
    );
  });

  it('offers nothing to attach where the reader can’t send', async () => {
    renderConversation(
      directFixture(1, {
        members: [memberOf(member, {active: false})],
        viewer: {
          canSend: false,
          canRename: false,
          canManageMembers: false,
          canLeave: false,
          history: 'from_start'
        }
      }),
      [messageFixture(1)]
    );

    await screen.findByRole('textbox', {name: 'Message Theo Mensah'});
    expect(screen.queryByRole('button', {name: 'Attach images or files'})).toBeNull();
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

  it('says who added each person to it, and what they chose', async () => {
    const [ada] = colleagues(1);
    const {user} = renderConversation(group, [], {
      [MEMBERS]: () =>
        json({
          items: [
            memberOf(owner, {role: 'admin'}),
            memberOf(admin, {history: 'shared', addedBy: summaryOf(owner)}),
            memberOf(member, {history: 'since_joining', addedBy: summaryOf(admin)}),
            memberOf(ada!, {history: 'since_joining', addedBy: null})
          ]
        })
    });

    await user.click(await screen.findByRole('button', {name: 'More actions'}));
    await user.click(await screen.findByRole('menuitem', {name: 'People'}));

    const dialog = await screen.findByRole('dialog', {name: 'People (3)'});
    const rows = await within(dialog).findAllByRole('row');
    expect(rows.map(row => row.textContent)).toEqual([
      // There from the start: neither.
      expect.stringMatching(/Admin · Chief Operating Officer · Operations$/),
      expect.stringContaining('People Partner · People · Added by you · Chat history shared'),
      expect.stringContaining(
        'Software Engineer · Engineering · Added by Priya Raman · New messages only'
      ),
      // Who added them isn't known: the choice alone.
      expect.stringContaining('Analyst · Finance · New messages only')
    ]);
  });

  it('opens where the reader’s history starts, when they were added with only new messages', async () => {
    renderConversation(
      groupChatFixture(2, {viewer: {...group.viewer, history: 'since_joining'}}),
      [messageFixture(1)]
    );

    const region = await screen.findByRole('region', {name: 'Messages in Design team'});
    expect(
      await within(region).findByText('You can read messages sent since you joined')
    ).toBeDefined();
  });

  it('opens with no such line for someone who can read it all', async () => {
    renderConversation(group, [messageFixture(1)]);

    const region = await screen.findByRole('region', {name: 'Messages in Design team'});
    await within(region).findByText('Message number 1');
    expect(within(region).queryByText('You can read messages sent since you joined')).toBeNull();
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

// Betelgeuse, part 5: typing and presence on the conversation page.
describe('typing and presence', () => {
  /** What the page sent on the realtime stream, of `type`. */
  const sentOf = (type: string) =>
    latestSocket()
      .sentMessages.filter(message => message.type === type)
      .map(message => message.data);

  async function openLive(conversation: Conversation, routes: MockRoutes = {}) {
    const rendered = renderConversation(conversation, [messageFixture(1)], routes);
    await screen.findByRole('region', {name: /^Messages in /});
    latestSocket().ready();
    return rendered;
  }

  it('says the reader is typing as they write, and stops when they send', async () => {
    const {user} = await openLive(directFixture(), {[SEND]: sent(2)});
    const data = {conversationId: conversationId(1)};

    await user.type(composer(), 'Lunch?');
    expect(sentOf('typing.start')).toEqual([data]);

    await user.keyboard('{Enter}');
    expect(sentOf('typing.stop')).toEqual([data]);
  });

  it('stops saying the reader is typing when they leave the conversation', async () => {
    const {user, router} = await openLive(directFixture(), {
      'GET /api/v1/conversations': () => json(conversationsPageFixture([directFixture()]))
    });

    await user.type(composer(), 'Half a thought');
    expect(sentOf('typing.stop')).toEqual([]);
    await act(() => router.navigate({to: '/chat'}));

    expect(sentOf('typing.stop')).toEqual([{conversationId: conversationId(1)}]);
  });

  it('says nothing about typing while the connection is down', async () => {
    const {user} = renderConversation(directFixture(), [messageFixture(1)]);
    await screen.findByRole('region', {name: 'Messages in Theo Mensah'});

    await user.type(composer(), 'Lunch?');
    expect(latestSocket().clientMessages).toEqual([]);
  });

  it('shows who is typing under the messages, until they stop or their message arrives', async () => {
    await openLive(groupChatFixture());
    const line = within(thread()).getByRole('status');
    const typing = (userId: string) => ({conversationId: conversationId(2), userId});

    latestSocket().send('typing.started', typing(admin.id));
    expect(line.textContent).toBe('Priya Raman is typing…');
    latestSocket().send('typing.started', typing(member.id));
    expect(line.textContent).toBe('Priya Raman and Theo Mensah are typing…');

    latestSocket().send('typing.stopped', typing(admin.id));
    expect(line.textContent).toBe('Theo Mensah is typing…');
    latestSocket().send('message.created', {
      conversationId: conversationId(2),
      message: messageFixture(3, {conversationId: conversationId(2), author: summaryOf(member)})
    });
    await waitFor(() => expect(line.textContent).toBe(''));
  });

  it('names someone typing in a big group once its people have loaded', async () => {
    const [ada] = colleagues(1);
    await openLive(groupChatFixture(), {
      [MEMBERS]: () => json({items: [memberOf(owner), memberOf(admin), memberOf(ada!)]})
    });

    latestSocket().send('typing.started', {conversationId: conversationId(2), userId: ada!.id});

    const line = within(thread()).getByRole('status');
    await waitFor(() => expect(line.textContent).toBe('Colleague 100 is typing…'));
  });

  it('watches the other person in a one-to-one, and says when they’re active', async () => {
    await openLive(directFixture());
    await waitFor(() => expect(sentOf('presence.watch')).toEqual([{userIds: [member.id]}]));
    expect(screen.queryByText('Active now')).toBeNull();

    latestSocket().send('presence', {people: [{userId: member.id, active: true}]});
    const header = screen.getByRole('heading', {level: 1, name: 'Theo Mensah'}).parentElement!
      .parentElement!;
    expect(within(header).getByText('Active now').closest('[role="status"]')).not.toBeNull();
    expect(header.querySelector('[data-presence]')).not.toBeNull();

    latestSocket().send('presence.changed', {userId: member.id, active: false});
    expect(screen.queryByText('Active now')).toBeNull();
    expect(header.querySelector('[data-presence]')).toBeNull();
  });

  it('watches the people in a group while they’re listed, and says who is active', async () => {
    const {user} = await openLive(groupChatFixture(), {
      [MEMBERS]: () =>
        json({
          items: [
            memberOf(owner, {role: 'admin'}),
            memberOf(admin),
            memberOf(member, {active: false})
          ]
        })
    });
    // The header's avatars carry no presence in a group: nobody is watched yet.
    expect(sentOf('presence.watch')).toEqual([]);

    await user.click(screen.getByRole('button', {name: 'More actions'}));
    await user.click(await screen.findByRole('menuitem', {name: 'People'}));
    const dialog = await screen.findByRole('dialog', {name: 'People (3)'});
    await within(dialog).findAllByRole('row');
    // Never the reader, nor someone deactivated.
    await waitFor(() => expect(sentOf('presence.watch')).toEqual([{userIds: [admin.id]}]));

    latestSocket().send('presence', {people: [{userId: admin.id, active: true}]});
    const rows = within(dialog).getAllByRole('row');
    expect(rows[1]!.textContent).toContain('Priya RamanActive now · People Partner · People');
    expect(rows[1]!.querySelector('[data-presence]')).not.toBeNull();
    expect(rows[0]!.querySelector('[data-presence]')).toBeNull();
  });
});
