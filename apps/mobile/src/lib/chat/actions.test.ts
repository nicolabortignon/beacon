import { describe, expect, it } from 'vitest';
import { ada, directConversation, me, message, messageId, photo } from '../../test/chatFixtures';
import type { ApiError } from '../api';
import {
  DELETE_MESSAGE_COPY,
  DISCARD_EDIT_COPY,
  actionFailure,
  chatMessageActions,
  copyableText,
  reactionAnnouncement,
  reactionPickerMessage,
  replyQuoteOf,
  reactionsRoute,
} from './actions';

const http = (status: number, code: string | null, detail: string | null = null, fieldErrors: { field: string; message: string }[] = []): ApiError =>
  ({ kind: 'http', status, code, title: null, detail, fieldErrors, retryAfterSeconds: null }) as ApiError;

const sent = Date.parse('2027-01-01T10:01:00Z');
const hour = 60 * 60 * 1000;

describe('chatMessageActions', () => {
  const conversation = directConversation();

  it('lets the reader reply to and react to any message, edit theirs for 24 hours and delete theirs, and report others’', () => {
    expect(chatMessageActions(message(1, me), conversation, me.id, sent + hour)).toEqual({ canReply: true, canReact: true, canEdit: true, canDelete: true, canReport: false });
    expect(chatMessageActions(message(1, me), conversation, me.id, sent + 25 * hour)).toMatchObject({ canEdit: false, canDelete: true });
    expect(chatMessageActions(message(1, ada), conversation, me.id, sent)).toEqual({ canReply: true, canReact: true, canEdit: false, canDelete: false, canReport: true });
  });

  it('offers nothing on a tombstone', () => {
    const gone = message(1, ada, { body: '', deletedAt: '2027-01-01T11:00:00Z' });
    expect(chatMessageActions(gone, conversation, me.id, sent)).toEqual({ canReply: false, canReact: false, canEdit: false, canDelete: false, canReport: false });
  });

  it('offers only deleting one’s own once the reader may no longer send', () => {
    const closed = directConversation({ viewer: { ...directConversation().viewer, canSend: false, canRename: false, canManageMembers: false, canLeave: false } });
    expect(chatMessageActions(message(1, me), closed, me.id, sent)).toEqual({ canReply: false, canReact: false, canEdit: false, canDelete: true, canReport: false });
  });

  it('offers nothing once the reader has left, or on a message still on its way', () => {
    expect(chatMessageActions(message(1, ada), conversation, me.id, sent, { removed: true })).toEqual({});
    expect(chatMessageActions(undefined, conversation, me.id, sent)).toEqual({});
  });
});

describe('replyQuoteOf', () => {
  it('quotes the message being answered as the reader sees it, in plain text, with its attachments counted', () => {
    const quoted = message(3, ada, { body: 'See **this**', attachments: [photo('m-1')] });
    expect(replyQuoteOf(quoted)).toEqual({ state: 'visible', id: messageId(3), author: ada, excerpt: 'See this', attachmentCount: 1 });
    expect(replyQuoteOf(message(4, ada, { body: '', attachments: [photo('m-2')] }))).toMatchObject({ excerpt: null, attachmentCount: 1 });
  });
});

describe('actionFailure', () => {
  it('gives the server’s reason when it refuses', () => {
    const late = http(403, 'forbidden', 'Messages can be edited for 24 hours after they’re sent.');
    expect(actionFailure('edit', late)).toEqual({ title: 'Your changes weren’t saved', message: 'Messages can be edited for 24 hours after they’re sent.' });
    expect(actionFailure('delete', http(403, 'forbidden', 'Only its author can delete a message.'))).toEqual({
      title: 'The message wasn’t deleted',
      message: 'Only its author can delete a message.',
    });
  });

  it('gives the body’s problem for an edit the server turned down', () => {
    expect(actionFailure('edit', http(422, 'validation_failed', null, [{ field: 'body', message: 'A message can have at most 50 mentions.' }]))).toMatchObject({
      message: 'A message can have at most 50 mentions.',
    });
  });

  it('says a message that’s gone is gone, and when to try again', () => {
    expect(actionFailure('react', http(404, 'not_found'))?.message).toBe('This message isn’t available any more.');
    expect(actionFailure('react', { ...http(429, 'rate_limited'), retryAfterSeconds: 20 } as ApiError)).toEqual({
      title: 'Your reaction wasn’t saved',
      message: 'You’re doing that quickly. Try again in 20 seconds.',
    });
    expect(actionFailure('delete', { kind: 'network' })?.message).toBe("Can't reach the server. Check your connection, then try again.");
  });

  it('says nothing once the session has ended', () => {
    expect(actionFailure('edit', http(401, 'unauthorized'))).toBeNull();
  });
});

describe('words', () => {
  it('asks before deleting, and before discarding an edit', () => {
    expect(DELETE_MESSAGE_COPY).toEqual({
      title: 'Delete message?',
      message: 'Everyone in this conversation will see that a message was deleted.',
      confirm: 'Delete',
      cancel: 'Cancel',
    });
    expect(DISCARD_EDIT_COPY).toEqual({ title: 'Discard changes?', confirm: 'Discard', cancel: 'Keep editing' });
  });

  it('announces the reader’s own reactions', () => {
    expect(reactionAnnouncement('love')).toBe('Reacted with Love');
    expect(reactionAnnouncement(null)).toBe('Reaction removed');
  });
});

describe('reactionsRoute', () => {
  it('opens who reacted to a message with the counts people used', () => {
    const reacted = message(2, ada, { reactions: { counts: { like: 3, love: 1, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0 }, total: 4, viewerReaction: null } });
    expect(reactionsRoute('k-1', reacted)).toEqual({ pathname: '/chat/[id]/reactions', params: { id: 'k-1', message: messageId(2), counts: 'like:3,love:1' } });
  });
});

describe('reactionPickerMessage', () => {
  const byId = (...messages: ReturnType<typeof message>[]) => new Map(messages.map((entry) => [entry.id, entry]));

  it('is the message the picker is open for, while it can be reacted to', () => {
    expect(reactionPickerMessage(byId(message(1)), messageId(1))).toEqual(message(1));
  });

  it('is nothing once that message is deleted, removed or gone, so the picker closes', () => {
    expect(reactionPickerMessage(byId(message(1, ada, { body: '', deletedAt: '2027-01-01T11:00:00Z' })), messageId(1))).toBeUndefined();
    expect(reactionPickerMessage(byId(message(1, ada, { body: '', removedByModerator: true })), messageId(1))).toBeUndefined();
    expect(reactionPickerMessage(byId(message(2)), messageId(1))).toBeUndefined();
    expect(reactionPickerMessage(byId(message(1)), null)).toBeUndefined();
  });
});

describe('copyableText', () => {
  it('is a message’s plain text, or nothing to copy when it has none (a tombstone’s body is empty)', () => {
    expect(copyableText('Lunch at **one**?')).toBe('Lunch at one?');
    expect(copyableText('')).toBeNull();
    expect(copyableText('  \n ')).toBeNull();
    expect(copyableText(undefined)).toBeNull();
  });
});
