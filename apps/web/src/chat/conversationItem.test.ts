import {describe, expect, it} from 'vitest';
import {
  admin,
  directFixture,
  groupChatFixture,
  member,
  memberOf,
  messageId,
  messageTime,
  owner
} from '../test/chatFixtures';
import {summaryOf} from '../test/fixtures';
import {personPhoto, withPhoto} from '../test/mockApi';
import {excerptOf, parsedBody} from './body';
import {
  conversationAvatar,
  conversationItem,
  conversationSubtitle,
  excerptLine,
  lastMessageDeletion
} from './conversationItem';

const lastBy = (author: typeof owner, excerpt: string | null = 'See you at ten') => ({
  id: messageId(9),
  author: summaryOf(author),
  excerpt,
  attachmentCount: 0,
  createdAt: messageTime(9),
  deletedAt: null,
  removedByModerator: false
});

describe('conversationItem', () => {
  it('names a one-to-one after the other person, in their colour, linking to it', () => {
    const item = conversationItem(directFixture(1, {unreadCount: 3}), owner.id);
    expect(item).toStrictEqual({
      id: directFixture().id,
      name: 'Theo Mensah',
      avatarId: member.id,
      avatarPhoto: null,
      excerpt: 'Message number 1',
      lastActivityAt: messageTime(1),
      unreadCount: 3,
      href: `/chat/${directFixture().id}`
    });
  });

  it('names a group by its name, or its people', () => {
    expect(conversationItem(groupChatFixture(), owner.id)).toMatchObject({
      name: 'Design team',
      avatarId: undefined
    });
    expect(conversationItem(groupChatFixture(2, {name: null}), owner.id).name).toBe(
      'Priya Raman and Theo Mensah'
    );
  });

  it('gives a group’s members, in the server’s order, and its size, the reader included', () => {
    const item = conversationItem(groupChatFixture(2, {memberCount: 20}), owner.id);
    expect(item.members).toEqual([
      {id: admin.id, name: 'Priya Raman', photo: null},
      {id: member.id, name: 'Theo Mensah', photo: null}
    ]);
    expect(item.memberCount).toBe(20);
  });

  it('carries the other person’s photo, and each member’s, for their avatars', () => {
    const direct = directFixture(1, {members: [memberOf(withPhoto(member, 3))]});
    const group = groupChatFixture(2, {
      members: [memberOf(withPhoto(admin, 2)), memberOf(member)]
    });

    expect(conversationItem(direct, owner.id).avatarPhoto).toEqual(personPhoto(3));
    expect(conversationItem(group, owner.id).members?.map(person => person.photo)).toEqual([
      personPhoto(2),
      null
    ]);
  });
});

describe('conversationAvatar', () => {
  it('is a one-to-one’s other person, or a group’s listed members and its size', () => {
    const direct = directFixture(1, {members: [memberOf(withPhoto(member, 3))]});
    expect(conversationAvatar(direct)).toStrictEqual({
      avatarId: member.id,
      avatarPhoto: personPhoto(3)
    });
    expect(conversationAvatar(groupChatFixture(2, {memberCount: 20}))).toStrictEqual({
      avatarId: undefined,
      avatarPhoto: undefined,
      members: [
        {id: admin.id, name: 'Priya Raman', photo: null},
        {id: member.id, name: 'Theo Mensah', photo: null}
      ],
      memberCount: 20
    });
  });

  it('is what the list row shows', () => {
    for (const conversation of [directFixture(), groupChatFixture()]) {
      expect(conversationItem(conversation, owner.id)).toMatchObject(
        conversationAvatar(conversation)
      );
    }
  });
});

describe('excerptLine', () => {
  it('says "You" for the reader’s own last message', () => {
    expect(excerptLine(directFixture(1, {lastMessage: lastBy(owner)}), owner.id)).toBe(
      'You: See you at ten'
    );
  });

  it('names the author in a group, not in a one-to-one', () => {
    expect(excerptLine(groupChatFixture(2, {lastMessage: lastBy(admin)}), owner.id)).toBe(
      'Priya Raman: See you at ten'
    );
    expect(excerptLine(directFixture(1, {lastMessage: lastBy(member)}), owner.id)).toBe(
      'See you at ten'
    );
  });

  it('is nothing without a message, or without text', () => {
    expect(excerptLine(groupChatFixture(2, {lastMessage: null}), owner.id)).toBeUndefined();
    expect(
      excerptLine(groupChatFixture(2, {lastMessage: lastBy(admin, null)}), owner.id)
    ).toBeUndefined();
  });

  it('says a message with no text has attachments, in @beacon/core’s words', () => {
    const photos = (author: typeof owner, attachmentCount: number) => ({
      ...lastBy(author, null),
      attachmentCount
    });
    // The preview counts them without their kinds: never "Photo", which a refresh would change.
    expect(excerptLine(directFixture(1, {lastMessage: photos(owner, 1)}), owner.id)).toBe(
      'You: Attachment'
    );
    expect(excerptLine(groupChatFixture(2, {lastMessage: photos(admin, 3)}), owner.id)).toBe(
      'Priya Raman: 3 attachments'
    );
    expect(excerptLine(directFixture(1, {lastMessage: photos(member, 2)}), owner.id)).toBe(
      '2 attachments'
    );
  });

  it('keeps to the text of a message that has attachments too', () => {
    const captioned = {...lastBy(member, 'The new office'), attachmentCount: 2};
    expect(excerptLine(directFixture(1, {lastMessage: captioned}), owner.id)).toBe(
      'The new office'
    );
  });
});

describe('a deleted last message', () => {
  const removedBy = (author: typeof owner, removedByModerator = true) => ({
    ...lastBy(author, null),
    deletedAt: messageTime(30),
    removedByModerator
  });

  it('has no excerpt line, and says how it was deleted, whoever wrote it', () => {
    for (const author of [owner, admin]) {
      const group = groupChatFixture(2, {lastMessage: removedBy(author)});
      expect(excerptLine(group, owner.id)).toBeUndefined();
      expect(conversationItem(group, owner.id)).toMatchObject({
        excerpt: undefined,
        lastMessageDeletion: {deletedAt: messageTime(30), removedByModerator: true}
      });
    }
    const direct = directFixture(1, {lastMessage: removedBy(member, false)});
    expect(lastMessageDeletion(direct)).toEqual({
      deletedAt: messageTime(30),
      removedByModerator: false
    });
  });

  it('is nothing for a message that’s there, or no message', () => {
    expect(lastMessageDeletion(directFixture())).toBeUndefined();
    expect(lastMessageDeletion(directFixture(1, {lastMessage: null}))).toBeUndefined();
  });
});

describe('conversationSubtitle', () => {
  it('gives a one-to-one’s job line, or says the account is deactivated', () => {
    expect(conversationSubtitle(directFixture())).toBe('Software Engineer · Engineering');
    expect(
      conversationSubtitle(directFixture(1, {members: [memberOf(member, {active: false})]}))
    ).toBe('Account deactivated');
  });

  it('counts a group’s people', () => {
    expect(conversationSubtitle(groupChatFixture())).toBe('3 people');
  });
});

describe('parsedBody', () => {
  it('parses each message once, and gives its plain text', () => {
    const message = {body: 'Hi **@[Theo Mensah](user:x)**, see <b>this</b>'};
    const first = parsedBody(message);
    expect(parsedBody(message)).toBe(first);
    expect(first.text).toBe('Hi @Theo Mensah, see <b>this</b>');
  });
});

describe('excerptOf', () => {
  it('keeps lines apart, as the server does', () => {
    expect(excerptOf({body: '# Plan\n\nThanks for **this**\n\n- one\n- two <i>raw</i>'})).toBe(
      'Plan · Thanks for this · one · two <i>raw</i>'
    );
    expect(excerptOf({body: 'Hi team\nThe build is green\n\nThanks!'})).toBe(
      'Hi team · The build is green · Thanks!'
    );
  });

  it('drops bidi overrides and isolates, and keeps marks', () => {
    expect(excerptOf({body: 'a \u202Eb\u202C \u2066c\u2069 \u200Fd'})).toBe('a b c \u200Fd');
  });

  it('cuts at 140 characters, the last being "…"', () => {
    const excerpt = excerptOf({body: `${'a'.repeat(138)} bcd`});
    expect(excerpt).toBe(`${'a'.repeat(138)}…`);
    expect(Array.from(excerpt ?? '')).toHaveLength(139);
    expect(excerptOf({body: 'x'.repeat(140)})).toBe('x'.repeat(140));
    expect(Array.from(excerptOf({body: '😀'.repeat(200)}) ?? '')).toHaveLength(140);
  });

  it('is null when there’s no text', () => {
    expect(excerptOf({body: '---'})).toBeNull();
  });
});
