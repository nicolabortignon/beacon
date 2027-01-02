import {describe, expect, it} from 'vitest';
import {
  messageFixture,
  messageId,
  messagesPageFixture,
  messageTime,
  owner
} from '../test/chatFixtures';
import {summaryOf} from '../test/fixtures';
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

  it('is empty before anything has loaded', () => {
    expect(threadContent(undefined, [], reader).messages).toEqual([]);
  });
});
