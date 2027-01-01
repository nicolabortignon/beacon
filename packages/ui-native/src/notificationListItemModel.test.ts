import { describe, expect, it } from 'vitest';
import { notificationLabel, notificationSummary } from './notificationListItemModel';

describe('notificationSummary', () => {
  it('sets the actor and the target in bold around the action', () => {
    expect(notificationSummary('Ada Lovelace', 'mentioned you in', 'Design')).toEqual([
      { text: 'Ada Lovelace', strong: true },
      { text: ' mentioned you in ', strong: false },
      { text: 'Design', strong: true },
    ]);
  });

  it('ends with the action when there is no target', () => {
    expect(notificationSummary('Ada Lovelace', 'reacted to your post', undefined)).toEqual([
      { text: 'Ada Lovelace', strong: true },
      { text: ' reacted to your post', strong: false },
    ]);
  });

  it('trims stray spaces and skips empty parts', () => {
    expect(notificationSummary(' Ada Lovelace ', '  replied to your post in ', '  ')).toEqual([
      { text: 'Ada Lovelace', strong: true },
      { text: ' replied to your post in', strong: false },
    ]);
  });
});

describe('notificationLabel', () => {
  const mention = { actorName: 'Ada Lovelace', action: 'mentioned you in', target: 'Design', time: '5 minutes ago' };

  it('reads the row in order: unread, the sentence, the excerpt, the time', () => {
    expect(notificationLabel({ ...mention, excerpt: 'Can you check the draft?', isUnread: true })).toBe(
      'Unread, Ada Lovelace mentioned you in Design, Can you check the draft?, 5 minutes ago',
    );
  });

  it('says nothing about read rows and skips a missing excerpt or target', () => {
    expect(notificationLabel({ ...mention, isUnread: false })).toBe('Ada Lovelace mentioned you in Design, 5 minutes ago');
    expect(notificationLabel({ actorName: 'Ada Lovelace', action: 'started following you', time: 'Yesterday', excerpt: ' ', isUnread: false })).toBe(
      'Ada Lovelace started following you, Yesterday',
    );
  });
});
