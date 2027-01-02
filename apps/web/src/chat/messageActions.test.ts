import type {ConversationMessage, ReactionSummary} from '@beacon/core';
import type {QueryClient} from '@tanstack/react-query';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {
  chatKeys,
  type ConversationsData,
  listedConversations,
  type MessagesData,
  messagesInOrder
} from '../lib/chat';
import {ApiProblemError} from '../lib/http';
import {createQueryClient} from '../lib/queryClient';
import {toast} from '../lib/toast';
import {
  conversationId,
  conversationsPageFixture,
  directFixture,
  messageFixture,
  messageId,
  messagesPageFixture,
  messageTime,
  owner
} from '../test/chatFixtures';
import {summaryOf} from '../test/fixtures';
import {json, mockApi, noContent, problem} from '../test/mockApi';
import {announce} from '../ui/announce';
import {applyRemoval} from './chatCache';
import {deleteMessage, editMessage, findMessage, reactToMessage} from './messageActions';

vi.mock('../lib/toast', () => ({toast: vi.fn(), closeAllToasts: vi.fn()}));
vi.mock('../ui/announce', () => ({announce: vi.fn()}));

const id = conversationId(1);
const EDIT = 'PATCH /api/v1/conversations/:id/messages/:messageId';
const DELETE = 'DELETE /api/v1/conversations/:id/messages/:messageId';
const REACT = 'PUT /api/v1/conversations/:id/messages/:messageId/reaction';
const UNREACT = 'DELETE /api/v1/conversations/:id/messages/:messageId/reaction';

const reactions = (fields: Partial<ReactionSummary> = {}): ReactionSummary => ({
  counts: {like: 1, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0},
  total: 1,
  viewerReaction: null,
  ...fields
});

/** The reader's message 1, with a reaction, and Theo's reply 2 quoting it. */
const mine = messageFixture(1, {author: summaryOf(owner), body: 'Lunch at noon?', reactions: reactions()});
const reply = messageFixture(2, {
  body: 'Sure',
  replyTo: {state: 'visible', id: messageId(1), author: mine.author, excerpt: 'Lunch at noon?', attachmentCount: 0}
});

let queryClient: QueryClient;

beforeEach(() => {
  vi.mocked(toast).mockClear();
  vi.mocked(announce).mockClear();
  queryClient = createQueryClient({maxRetries: 0});
  queryClient.setQueryData<MessagesData>(chatKeys.messages(id), {
    pages: [messagesPageFixture([mine, reply])],
    pageParams: [null]
  });
  queryClient.setQueryData<ConversationsData>(chatKeys.list(), {
    pages: [
      conversationsPageFixture([
        directFixture(1, {
          lastMessage: {...directFixture().lastMessage!, id: messageId(1), author: mine.author, excerpt: 'Lunch at noon?'}
        })
      ])
    ],
    pageParams: [null]
  });
});

const cached = () => messagesInOrder(queryClient.getQueryData<MessagesData>(chatKeys.messages(id)));
const preview = () =>
  listedConversations(queryClient.getQueryData<ConversationsData>(chatKeys.list()))[0]?.lastMessage;

/** Resolves when `release` is called: an answer still on its way. */
function held() {
  let release: () => void = () => {};
  const until = new Promise<void>(resolve => {
    release = resolve;
  });
  return {until, release};
}

describe('deleteMessage', () => {
  it('shows the tombstone at once, with quotes of it and the preview saying it was deleted', async () => {
    const answer = held();
    const api = mockApi({
      routes: {
        [DELETE]: async () => {
          await answer.until;
          return noContent();
        }
      }
    });

    const deleting = deleteMessage(queryClient, id, messageId(1));

    expect(cached()[0]).toMatchObject({body: '', removedByModerator: false, reactions: {total: 0}});
    expect(cached()[0]?.deletedAt).not.toBeNull();
    expect(cached()[1]?.replyTo?.state).toBe('deleted');
    expect(preview()).toMatchObject({excerpt: null});
    expect(announce).toHaveBeenCalledWith('Message deleted');
    answer.release();
    await deleting;
    expect(api.calls(DELETE)).toHaveLength(1);
    expect(cached()[0]?.deletedAt).not.toBeNull();
    expect(toast).not.toHaveBeenCalled();
  });

  it('puts the message, its quotes and the preview back when the server refuses, and says why', async () => {
    mockApi({
      routes: {
        [DELETE]: () =>
          problem(403, 'forbidden', {detail: 'Only its author can delete a message.'})
      }
    });

    await deleteMessage(queryClient, id, messageId(1));

    expect(cached()).toEqual([mine, reply]);
    expect(preview()).toMatchObject({excerpt: 'Lunch at noon?', deletedAt: null});
    expect(toast).toHaveBeenCalledExactlyOnceWith(
      'negative',
      'The message wasn’t deleted. Only its author can delete a message.'
    );
  });
});

describe('editMessage', () => {
  it('puts the server’s message in place, and the new text in quotes of it and the preview', async () => {
    const edited: ConversationMessage = {...mine, body: 'Lunch at **one**?', editedAt: messageTime(5)};
    const api = mockApi({routes: {[EDIT]: () => json(edited)}});

    expect(await editMessage(queryClient, id, messageId(1), 'Lunch at **one**?')).toBe(true);

    expect(api.calls(EDIT)[0]?.body).toEqual({body: 'Lunch at **one**?'});
    expect(cached()[0]).toEqual(edited);
    expect(cached()[1]?.replyTo?.excerpt).toBe('Lunch at one?');
    expect(preview()?.excerpt).toBe('Lunch at one?');
    expect(announce).toHaveBeenCalledWith('Message edited');
  });

  it('keeps the message as it was and says the server’s reason when the edit is refused', async () => {
    mockApi({
      routes: {
        [EDIT]: () =>
          problem(403, 'forbidden', {
            detail: 'Messages can be edited for 24 hours after they’re sent.'
          })
      }
    });

    expect(await editMessage(queryClient, id, messageId(1), 'Too late')).toBe(false);

    expect(cached()[0]).toEqual(mine);
    expect(toast).toHaveBeenCalledExactlyOnceWith(
      'negative',
      'Your edit wasn’t saved. Messages can be edited for 24 hours after they’re sent.'
    );
  });

  it('leaves a message deleted while the edit was on its way as its tombstone', async () => {
    const answer = held();
    const edited: ConversationMessage = {...mine, body: 'Lunch at one?', editedAt: messageTime(5)};
    mockApi({
      routes: {
        [EDIT]: async () => {
          await answer.until;
          return json(edited);
        }
      }
    });
    const saving = editMessage(queryClient, id, messageId(1), 'Lunch at one?');
    // Deleted from another tab or device meanwhile: message.deleted arrives first.
    const removal = {deletedAt: messageTime(6), removedByModerator: false};
    applyRemoval(queryClient, id, messageId(1), removal);
    const tombstone = cached()[0];

    answer.release();
    await saving;

    expect(cached()[0]).toEqual(tombstone);
    expect(cached()[0]).toMatchObject({body: '', ...removal});
    expect(cached()[1]?.replyTo?.state).toBe('deleted');
    expect(preview()).toMatchObject({excerpt: null, ...removal});
  });

  it('says what was wrong with the text', async () => {
    mockApi({
      routes: {
        [EDIT]: () =>
          problem(422, 'validation_failed', {errors: [{field: 'body', message: 'Write a message.'}]})
      }
    });

    await editMessage(queryClient, id, messageId(1), '');

    expect(toast).toHaveBeenCalledWith('negative', 'Your edit wasn’t saved. Write a message.');
  });
});

describe('reactToMessage', () => {
  it('shows the reaction at once, then the server’s counts, and says so', async () => {
    const answer = held();
    const server = reactions({counts: {...reactions().counts, love: 2}, total: 3, viewerReaction: 'love'});
    const api = mockApi({
      routes: {
        [REACT]: async () => {
          await answer.until;
          return json(server);
        }
      }
    });

    reactToMessage(queryClient, id, messageId(1), 'love');

    expect(cached()[0]?.reactions).toEqual(
      reactions({counts: {...reactions().counts, love: 1}, total: 2, viewerReaction: 'love'})
    );
    answer.release();
    await vi.waitFor(() => expect(cached()[0]?.reactions).toEqual(server));
    expect(api.calls(REACT)[0]?.body).toEqual({type: 'love'});
    expect(announce).toHaveBeenCalledWith('Reacted with Love.');
  });

  it('takes the reaction back', async () => {
    queryClient.setQueryData<MessagesData>(chatKeys.messages(id), {
      pages: [messagesPageFixture([{...mine, reactions: reactions({viewerReaction: 'like'})}])],
      pageParams: [null]
    });
    const api = mockApi({routes: {[UNREACT]: () => json(reactions({counts: {...reactions().counts, like: 0}, total: 0}))}});

    reactToMessage(queryClient, id, messageId(1), null);

    expect(cached()[0]?.reactions).toMatchObject({total: 0, viewerReaction: null});
    await vi.waitFor(() => expect(api.calls(UNREACT)).toHaveLength(1));
    await vi.waitFor(() => expect(announce).toHaveBeenCalledWith('Reaction removed.'));
  });

  it('goes back to the reaction the server had, and says why, when it’s refused', async () => {
    mockApi({routes: {[REACT]: () => problem(403, 'forbidden', {detail: 'This message was deleted.'})}});

    reactToMessage(queryClient, id, messageId(1), 'love');

    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        'negative',
        'Your reaction wasn’t saved. This message was deleted.'
      )
    );
    expect(cached()[0]?.reactions).toEqual(reactions());
  });

  it('sends quick changes one after another, and shows only the last answer', async () => {
    const first = held();
    const api = mockApi({
      routes: {
        [REACT]: async ({body}) => {
          const type = (body as {type: 'love' | 'sad'}).type;
          if (type === 'love') await first.until;
          return json(reactions({counts: {...reactions().counts, [type]: 1}, total: 2, viewerReaction: type}));
        }
      }
    });

    reactToMessage(queryClient, id, messageId(1), 'love');
    reactToMessage(queryClient, id, messageId(1), 'sad');
    expect(cached()[0]?.reactions.viewerReaction).toBe('sad');
    first.release();

    await vi.waitFor(() => expect(api.calls(REACT)).toHaveLength(2));
    await vi.waitFor(() =>
      expect(cached()[0]?.reactions).toEqual(
        reactions({counts: {...reactions().counts, sad: 1}, total: 2, viewerReaction: 'sad'})
      )
    );
    expect(api.calls(REACT).map(call => call.body)).toEqual([{type: 'love'}, {type: 'sad'}]);
  });
});

describe('findMessage', () => {
  it('loads older pages until the message is there', async () => {
    let pages = 0;
    const loadOlder = vi.fn(async () => {
      pages += 1;
      if (pages === 2) {
        const data = queryClient.getQueryData<MessagesData>(chatKeys.messages(id))!;
        queryClient.setQueryData<MessagesData>(chatKeys.messages(id), {
          ...data,
          pages: [...data.pages, messagesPageFixture([messageFixture(0)])]
        });
      }
    });

    const found = await findMessage(queryClient, id, messageFixture(0).id, {
      loadOlder,
      hasOlder: () => true
    });

    expect(found).toBe(true);
    expect(loadOlder).toHaveBeenCalledTimes(2);
  });

  it('gives up after five pages, or when there are no older ones, and says so', async () => {
    const loadOlder = vi.fn(async () => {});

    expect(await findMessage(queryClient, id, 'missing', {loadOlder, hasOlder: () => true})).toBe(false);
    expect(loadOlder).toHaveBeenCalledTimes(5);
    expect(await findMessage(queryClient, id, 'missing', {loadOlder, hasOlder: () => false})).toBe(false);
    expect(loadOlder).toHaveBeenCalledTimes(5);
    expect(toast).toHaveBeenCalledWith('neutral', 'That message is too far back to show here.');
  });

  it('says older messages couldn’t be loaded when a page fails, not that it’s too far back', async () => {
    const loadOlder = vi.fn(async () => {
      throw new ApiProblemError(503, {type: 'about:blank', title: 'Unavailable', status: 503});
    });

    expect(await findMessage(queryClient, id, 'missing', {loadOlder, hasOlder: () => true})).toBe(false);

    expect(loadOlder).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledExactlyOnceWith(
      'negative',
      'The quoted message couldn’t be loaded. Beacon ran into a problem. Try again in a moment.'
    );
  });

  it('stops, saying nothing, once it’s no longer wanted', async () => {
    const stop = new AbortController();
    const loadOlder = vi.fn(async () => {
      // The reader went to another conversation while the first page loaded.
      stop.abort();
    });

    const found = await findMessage(queryClient, id, 'missing', {
      loadOlder,
      hasOlder: () => true,
      signal: stop.signal
    });

    expect(found).toBe(false);
    expect(loadOlder).toHaveBeenCalledOnce();
    expect(toast).not.toHaveBeenCalled();
  });
});
