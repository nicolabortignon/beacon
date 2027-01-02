import { describe, expect, it } from 'vitest';
import type { components } from '@beacon/api';
import {
  NOTIFICATION_ACTIONS,
  NOTIFICATION_FALLBACK_ACTION,
  NOTIFICATION_KINDS,
  MODERATION_NOTIFICATION_KINDS,
  NOTIFICATION_FALLBACK_SENTENCE,
  isModerationNotification,
  isNotificationKind,
  notificationDestination,
  notificationSummary,
  type ListedNotification,
  type Notification,
  type NotificationKind,
} from './notifications';

const notification = (overrides: Partial<Notification> = {}): Notification => ({
  id: '01900000-0000-7000-8000-000000000001',
  kind: 'post_mention',
  actor: { id: 'u-1', displayName: 'Ana Silva', jobTitle: null, department: null, photo: null },
  group: { id: 'g-1', name: 'Marketing', privacy: 'open' },
  postId: 'p-1',
  commentId: null,
  commentParentId: null,
  excerpt: 'Launch on Friday?',
  moderation: null,
  createdAt: '2027-01-01T09:00:00Z',
  readAt: null,
  ...overrides,
});

/** A moderation notification (Eltanin): nobody named, no link unless a dismissed report's. */
const outcome = (overrides: Partial<Notification> = {}): Notification =>
  notification({
    kind: 'report_resolved',
    actor: null,
    postId: null,
    excerpt: null,
    moderation: { contentKind: 'post', outcome: 'dismissed', contentGone: false },
    ...overrides,
  });

/** The sentence a row shows, its parts joined as the list blocks join them. */
function sentence(kind: NotificationKind): string {
  return said(notification({ kind }));
}

/** A notification's sentence, its non-empty parts joined with spaces, as both apps' rows do. */
function said(notification: Notification | ListedNotification): string {
  const { actorName, action, target } = notificationSummary(notification);
  return [actorName, action, target].filter((part) => part !== '').join(' ');
}

describe('notifications', () => {
  it('lists every kind once', () => {
    // A kind added to the contract and not to the list fails to compile here.
    const everyKind: Record<components['schemas']['NotificationKind'], true> = {
      post_mention: true,
      comment_mention: true,
      post_comment: true,
      comment_reply: true,
      poll_closed: true,
      followed_post_comment: true,
      group_admin_appointed: true,
      required_group_added: true,
      report_resolved: true,
      content_removed: true,
      org_admin_joined: true,
    };
    expect([...NOTIFICATION_KINDS].sort()).toEqual(
      (Object.keys(everyKind) as NotificationKind[]).sort(),
    );
    expect(new Set(NOTIFICATION_KINDS).size).toBe(NOTIFICATION_KINDS.length);
  });
});

describe('notificationSummary', () => {
  it('says who did what, and where, for each kind, as the web and mobile apps word it', () => {
    expect(sentence('post_mention')).toBe('Ana Silva mentioned you in Marketing');
    expect(sentence('comment_mention')).toBe('Ana Silva mentioned you in a comment in Marketing');
    expect(sentence('post_comment')).toBe('Ana Silva commented on your post in Marketing');
    expect(sentence('comment_reply')).toBe('Ana Silva replied to your comment in Marketing');
    expect(sentence('poll_closed')).toBe('Ana Silva closed a poll you voted in, in Marketing');
    expect(sentence('followed_post_comment')).toBe(
      'Ana Silva commented on a post you follow in Marketing',
    );
    expect(sentence('group_admin_appointed')).toBe('Ana Silva made you an admin of Marketing');
    expect(sentence('required_group_added')).toBe(
      'Ana Silva added you to the required group Marketing',
    );
    expect(sentence('org_admin_joined')).toBe(
      'Ana Silva used their admin rights to join Marketing',
    );
  });

  it('has words for every kind', () => {
    for (const kind of NOTIFICATION_KINDS) expect(NOTIFICATION_ACTIONS[kind]).toMatch(/\S/);
  });

  it('gives the parts the list rows take: the actor and the group in bold around the action', () => {
    expect(notificationSummary(notification({ kind: 'comment_reply' }))).toEqual({
      actorName: 'Ana Silva',
      action: 'replied to your comment in',
      target: 'Marketing',
    });
  });
});

describe('a kind the app doesn’t know', () => {
  const unknown = (overrides: Partial<ListedNotification> = {}): ListedNotification => ({
    ...notification(),
    kind: 'unknown',
    rawKind: 'post_reaction',
    ...overrides,
  });

  it('says who was active, and where, as the web app does', () => {
    const { actorName, action, target } = notificationSummary(unknown());
    expect(`${actorName} ${action} ${target}`).toBe('Ana Silva was active in Marketing');
    expect(NOTIFICATION_FALLBACK_ACTION).toBe('was active in');
  });

  it('gets the same words when an app passes the server’s name for it straight through', () => {
    const raw = { ...notification(), kind: 'post_reaction' } as unknown as Notification;
    expect(notificationSummary(raw).action).toBe('was active in');
    // Not something every object has, such as its constructor.
    expect(notificationSummary({ ...raw, kind: 'constructor' as NotificationKind }).action).toBe(
      'was active in',
    );
  });

  it('opens the post, whatever comment it names', () => {
    expect(
      notificationDestination(unknown({ commentId: 'c-9', commentParentId: 'c-7' })),
    ).toEqual({ kind: 'post', postId: 'p-1', commentId: null, replyId: null });
  });

  it('opens the group when it isn’t about a post', () => {
    expect(notificationDestination(unknown({ postId: null }))).toEqual({
      kind: 'group',
      groupId: 'g-1',
    });
  });

  it('is told apart from the kinds the app knows', () => {
    for (const kind of NOTIFICATION_KINDS) expect(isNotificationKind(kind)).toBe(true);
    for (const kind of ['unknown', 'post_reaction', 'toString', 7, null]) {
      expect(isNotificationKind(kind)).toBe(false);
    }
  });
});

describe('notificationDestination', () => {
  it('leads to the post for post kinds', () => {
    expect(notificationDestination(notification({ kind: 'poll_closed' }))).toEqual({
      kind: 'post',
      postId: 'p-1',
      commentId: null,
      replyId: null,
    });
  });

  it('leads to the group for a notification about the group itself', () => {
    expect(
      notificationDestination(
        notification({ kind: 'group_admin_appointed', postId: null, excerpt: null }),
      ),
    ).toEqual({ kind: 'group', groupId: 'g-1' });
  });

  it('leads to a top-level comment on the post', () => {
    expect(
      notificationDestination(notification({ kind: 'post_comment', commentId: 'c-7' })),
    ).toEqual({ kind: 'post', postId: 'p-1', commentId: 'c-7', replyId: null });
  });

  it('leads to a reply in its top-level comment’s thread', () => {
    expect(
      notificationDestination(
        notification({ kind: 'comment_reply', commentId: 'c-9', commentParentId: 'c-7' }),
      ),
    ).toEqual({ kind: 'post', postId: 'p-1', commentId: 'c-7', replyId: 'c-9' });
  });
});

describe('moderation notifications (Eltanin)', () => {
  it('are the two kinds that name nobody', () => {
    expect([...MODERATION_NOTIFICATION_KINDS].sort()).toEqual(['content_removed', 'report_resolved']);
    expect(isModerationNotification({ kind: 'report_resolved' })).toBe(true);
    expect(isModerationNotification({ kind: 'content_removed' })).toBe(true);
    expect(isModerationNotification({ kind: 'post_mention' })).toBe(false);
    expect(isModerationNotification({ kind: 'unknown' })).toBe(false);
  });

  it('tell a reporter what came of their report, never who decided', () => {
    const removed = (contentKind: 'post' | 'comment' | 'message') =>
      said(outcome({ moderation: { contentKind, outcome: 'removed', contentGone: false } }));
    expect(removed('post')).toBe('Your report was reviewed: the post was removed');
    expect(removed('comment')).toBe('Your report was reviewed: the comment was removed');
    expect(removed('message')).toBe('Your report was reviewed: the message was removed');
    for (const contentKind of ['post', 'comment', 'message'] as const) {
      expect(
        said(outcome({ moderation: { contentKind, outcome: 'dismissed', contentGone: false } })),
      ).toBe('Your report was reviewed: no action was needed');
    }
  });

  it('tell a reporter when there was nothing left to remove', () => {
    // Its author deleted it, or it went with its post, thread or conversation, before the
    // decision: the removal removed nothing, so the words don't say it did.
    const gone = (contentKind: 'post' | 'comment' | 'message') =>
      said(outcome({ moderation: { contentKind, outcome: 'removed', contentGone: true } }));
    expect(gone('post')).toBe('Your report was reviewed: the post is no longer there');
    expect(gone('comment')).toBe('Your report was reviewed: the comment is no longer there');
    expect(gone('message')).toBe('Your report was reviewed: the message is no longer there');
  });

  it('tell an author where a moderator removed their post, comment or message', () => {
    const removed = (contentKind: 'post' | 'comment' | 'message', group: Notification['group']) =>
      said(
        outcome({
          kind: 'content_removed',
          group,
          moderation: { contentKind, outcome: 'removed', contentGone: false },
        }),
      );
    const engines = { id: 'g-1', name: 'Engines', privacy: 'secret' as const };
    expect(removed('post', engines)).toBe('A moderator removed your post in Engines');
    expect(removed('comment', engines)).toBe('A moderator removed your comment in Engines');
    // A group they can't see now (left, deleted) isn't named.
    expect(removed('post', null)).toBe('A moderator removed your post in a group');
    expect(removed('message', null)).toBe('A moderator removed your message in a chat');
  });

  it('give the row no person, and the group in bold when there is one', () => {
    expect(
      notificationSummary(
        outcome({
          kind: 'content_removed',
          moderation: { contentKind: 'post', outcome: 'removed', contentGone: false },
        }),
      ),
    ).toEqual({ actorName: '', action: 'A moderator removed your post in', target: 'Marketing' });
    expect(notificationSummary(outcome())).toEqual({
      actorName: '',
      action: 'Your report was reviewed: no action was needed',
      target: '',
    });
  });

  it('open a dismissed report the reporter can still read, and otherwise nothing', () => {
    expect(notificationDestination(outcome({ postId: 'p-1' }))).toEqual({
      kind: 'post',
      postId: 'p-1',
      commentId: null,
      replyId: null,
    });
    expect(
      notificationDestination(
        outcome({
          postId: 'p-1',
          commentId: 'c-9',
          commentParentId: 'c-7',
          moderation: { contentKind: 'comment', outcome: 'dismissed', contentGone: false },
        }),
      ),
    ).toEqual({ kind: 'post', postId: 'p-1', commentId: 'c-7', replyId: 'c-9' });
    // Removed, lost access, a chat message, or the author's: nothing to open, even with a group.
    expect(notificationDestination(outcome())).toEqual({ kind: 'none' });
    expect(
      notificationDestination(
        outcome({
          kind: 'content_removed',
          moderation: { contentKind: 'post', outcome: 'removed', contentGone: false },
        }),
      ),
    ).toEqual({ kind: 'none' });
  });

  it('fall back to general words without their details', () => {
    expect(said(outcome({ moderation: null }))).toBe(NOTIFICATION_ACTIONS.report_resolved);
    expect(said(outcome({ kind: 'content_removed', moderation: null }))).toBe(
      NOTIFICATION_ACTIONS.content_removed,
    );
  });
});

describe('a kind the app doesn’t know, from a newer server, without a person', () => {
  const unknown = (overrides: Partial<ListedNotification> = {}): ListedNotification => ({
    ...notification(),
    kind: 'unknown',
    rawKind: 'post_reaction',
    actor: null,
    ...overrides,
  });

  it('says there is something new, and where when it can', () => {
    expect(said(unknown())).toBe(`${NOTIFICATION_FALLBACK_SENTENCE} in Marketing`);
    expect(said(unknown({ group: null }))).toBe(NOTIFICATION_FALLBACK_SENTENCE);
    expect(NOTIFICATION_FALLBACK_SENTENCE).toBe('You have a new notification');
  });

  it('opens its post, its group, or nothing', () => {
    expect(notificationDestination(unknown()).kind).toBe('post');
    expect(notificationDestination(unknown({ postId: null }))).toEqual({
      kind: 'group',
      groupId: 'g-1',
    });
    expect(notificationDestination(unknown({ postId: null, group: null }))).toEqual({
      kind: 'none',
    });
  });
});
