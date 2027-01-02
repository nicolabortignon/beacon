import {describe, expect, it} from 'vitest';
import {
  messageFixture,
  messageId,
  messagesPageFixture,
  messageTime,
  owner
} from '../test/chatFixtures';
import {summaryOf} from '../test/fixtures';
import {fileFixture, imageFixture} from '../test/mediaFixtures';
import {personPhoto, withPhoto} from '../test/mockApi';
import type {MessagesData} from '../lib/chat';
import type {OutboxEntry} from './outbox';
import {chatMessageOf, threadContent} from './threadMessages';

const reader = summaryOf(owner);

function entry(n: number, fields: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    id: `outbox:k${n}`,
    key: `k${n}`,
    body: `Draft **${n}**`,
    attachments: [],
    createdAt: messageTime(100 + n),
    status: 'sending',
    ...fields
  };
}

describe('chatMessageOf', () => {
  it('gives the thread the author, plain text and time of someone else’s message', () => {
    expect(chatMessageOf(messageFixture(1, {body: 'See **you** at <b>ten</b>'}), owner.id)).toEqual(
      {
        id: messageId(1),
        authorId: messageFixture(1).author.id,
        authorName: 'Theo Mensah',
        authorPhoto: null,
        text: 'See you at <b>ten</b>',
        sentAt: messageTime(1),
        isOwn: false
      }
    );
  });

  it('carries the author’s photo, for the head of their messages', () => {
    const author = withPhoto(messageFixture(1).author, 4);

    expect(chatMessageOf(messageFixture(1, {author}), owner.id).authorPhoto).toEqual(
      personPhoto(4)
    );
  });

  it('marks the reader’s own messages as sent', () => {
    expect(chatMessageOf(messageFixture(1, {author: reader}), owner.id)).toMatchObject({
      authorName: 'Maya Lindqvist',
      isOwn: true,
      status: 'sent'
    });
  });
});

describe('chatMessageOf for a message with attachments', () => {
  it('says what they come to by their kinds, for the thread to show and say', () => {
    const photos = messageFixture(1, {body: '', attachments: [imageFixture(1), imageFixture(2)]});
    const mixed = messageFixture(2, {attachments: [imageFixture(3), fileFixture(4)]});

    expect(chatMessageOf(photos, owner.id)).toMatchObject({
      text: '',
      attachmentSummary: '2 photos'
    });
    expect(chatMessageOf(mixed, owner.id)).toMatchObject({attachmentSummary: '2 attachments'});
  });

  it('says nothing of attachments on a message without any', () => {
    expect(chatMessageOf(messageFixture(1), owner.id)).not.toHaveProperty('attachmentSummary');
  });
});

describe('chatMessageOf for a deleted message', () => {
  it('says a moderator removed it, with no text', () => {
    const removed = messageFixture(1, {
      body: '',
      deletedAt: messageTime(5),
      removedByModerator: true
    });

    expect(chatMessageOf(removed, owner.id)).toEqual({
      id: messageId(1),
      authorId: removed.author.id,
      authorName: 'Theo Mensah',
      authorPhoto: null,
      text: '',
      sentAt: messageTime(1),
      isOwn: false,
      deletedAt: messageTime(5),
      removedByModerator: true
    });
  });

  it('keeps the time it was deleted for one its author deleted', () => {
    const deleted = messageFixture(1, {author: reader, body: '', deletedAt: messageTime(5)});

    expect(chatMessageOf(deleted, owner.id)).toMatchObject({
      isOwn: true,
      text: '',
      deletedAt: messageTime(5),
      removedByModerator: false
    });
  });
});

describe('chatMessageOf for reactions, replies and edits', () => {
  const reactions = {
    counts: {like: 2, love: 0, celebrate: 0, thanks: 1, insightful: 0, funny: 0, sad: 0},
    total: 3,
    viewerReaction: 'like' as const
  };

  it('carries when it was edited, its reactions, and the quote of what it answers', () => {
    const reply = messageFixture(3, {
      editedAt: messageTime(4),
      reactions,
      replyTo: {
        state: 'visible',
        id: messageId(1),
        author: summaryOf(owner),
        excerpt: 'Lunch <b>at</b> noon?',
        attachmentCount: 2
      }
    });

    expect(chatMessageOf(reply, owner.id)).toMatchObject({
      editedAt: messageTime(4),
      reactions,
      // The reader's own message is "You"'s.
      quote: {
        state: 'visible',
        targetId: messageId(1),
        authorName: 'You',
        text: 'Lunch <b>at</b> noon?',
        attachmentSummary: '2 attachments'
      }
    });
  });

  it('quotes a deleted message by its author only, and an earlier one by nothing at all', () => {
    const deletedQuote = messageFixture(3, {
      replyTo: {state: 'deleted', id: messageId(1), author: messageFixture(1).author, excerpt: null, attachmentCount: 0}
    });
    const earlier = messageFixture(4, {
      replyTo: {state: 'unavailable', id: null, author: null, excerpt: null, attachmentCount: 0}
    });

    expect(chatMessageOf(deletedQuote, owner.id).quote).toEqual({
      state: 'deleted',
      targetId: messageId(1),
      authorName: 'Theo Mensah'
    });
    expect(chatMessageOf(earlier, owner.id).quote).toEqual({state: 'unavailable'});
  });

  it('leaves out what a plain message hasn’t: no edit, quote or reactions', () => {
    const plain = chatMessageOf(messageFixture(1), owner.id);

    expect(plain).not.toHaveProperty('editedAt');
    expect(plain).not.toHaveProperty('quote');
    expect(plain).not.toHaveProperty('reactions');
  });
});

describe('threadContent', () => {
  it('shows older pages first, then the outbox in the order written', () => {
    const data: MessagesData = {
      pages: [
        messagesPageFixture([messageFixture(3), messageFixture(4)], messageId(3)),
        messagesPageFixture([messageFixture(1), messageFixture(2)])
      ],
      pageParams: [null, messageId(3)]
    };
    const {messages, blocks} = threadContent(
      data,
      [entry(1), entry(2, {status: 'failed'})],
      reader
    );

    expect(messages.map(message => [message.id, message.status])).toEqual([
      [messageId(1), undefined],
      [messageId(2), undefined],
      [messageId(3), undefined],
      [messageId(4), undefined],
      ['outbox:k1', 'sending'],
      ['outbox:k2', 'failed']
    ]);
    expect(messages.at(-1)).toMatchObject({
      authorId: owner.id,
      authorName: 'Maya Lindqvist',
      text: 'Draft 2',
      isOwn: true
    });
    expect(blocks.get('outbox:k2')).toEqual([
      {
        type: 'paragraph',
        children: [
          {type: 'text', text: 'Draft '},
          {type: 'strong', children: [{type: 'text', text: '2'}]}
        ]
      }
    ]);
    expect(blocks.get(messageId(1))).toEqual([
      {type: 'paragraph', children: [{type: 'text', text: 'Message number 1'}]}
    ]);
  });

  it('gives each message’s attachments, the outbox’s too, for the thread to show', () => {
    const photo = imageFixture(1);
    const agenda = fileFixture(2);
    const data: MessagesData = {
      pages: [messagesPageFixture([messageFixture(1, {attachments: [photo]}), messageFixture(2)])],
      pageParams: [null]
    };

    const {messages, attachments} = threadContent(
      data,
      [entry(1, {body: '', attachments: [agenda]})],
      reader
    );

    expect(attachments.get(messageId(1))).toEqual([photo]);
    expect(attachments.get(messageId(2))).toEqual([]);
    expect(attachments.get('outbox:k1')).toEqual([agenda]);
    expect(messages.map(message => message.attachmentSummary)).toEqual([
      'Photo',
      undefined,
      'File'
    ]);
  });

  it('shows the quote a message on its way answers, and keeps each server message for its actions', () => {
    const data: MessagesData = {pages: [messagesPageFixture([messageFixture(1)])], pageParams: [null]};
    const reply = entry(1, {
      replyTo: {
        state: 'visible',
        id: messageId(1),
        author: messageFixture(1).author,
        excerpt: 'Message number 1',
        attachmentCount: 0
      }
    });

    const content = threadContent(data, [reply], reader);

    expect(content.messages[1]?.quote).toEqual({
      state: 'visible',
      targetId: messageId(1),
      authorName: 'Theo Mensah',
      text: 'Message number 1'
    });
    expect(content.sources.get(messageId(1))).toBe(data.pages[0]!.items[0]);
    expect(content.sources.has(reply.id)).toBe(false);
  });

  it('is empty before anything has loaded', () => {
    expect(threadContent(undefined, [], reader).messages).toEqual([]);
  });
});
