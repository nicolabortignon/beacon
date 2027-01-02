import type {NotificationKind} from '@beacon/core';
import {describe, expect, it} from 'vitest';
import {commentId} from '../test/engagementFixtures';
import {postId} from '../test/fixtures';
import {personPhoto, withPhoto} from '../test/mockApi';
import {notificationFixture} from '../test/notificationFixtures';
import {notificationItem} from './notificationItem';

/** The sentence a row shows, as NotificationList joins it. */
function sentence(kind: NotificationKind): string {
  const {actorName, action, target} = notificationItem(notificationFixture(1, {kind}));
  return [actorName, action, target].filter(Boolean).join(' ');
}

describe('notificationItem', () => {
  it('says what happened, and where, for each kind', () => {
    expect(sentence('post_mention')).toBe('Theo Mensah mentioned you in Design');
    expect(sentence('comment_mention')).toBe('Theo Mensah mentioned you in a comment in Design');
    expect(sentence('post_comment')).toBe('Theo Mensah commented on your post in Design');
    expect(sentence('comment_reply')).toBe('Theo Mensah replied to your comment in Design');
    expect(sentence('poll_closed')).toBe('Theo Mensah closed a poll you voted in, in Design');
  });

  it('tells someone they were made a group’s admin, and opens the group', () => {
    const notification = notificationFixture(1, {
      kind: 'group_admin_appointed',
      postId: null,
      excerpt: null
    });
    const item = notificationItem(notification);

    expect(sentence('group_admin_appointed')).toBe('Theo Mensah made you an admin of Design');
    expect(item.href).toBe(`/groups/${notification.group?.id}`);
    expect(item.excerpt).toBeUndefined();
  });

  it('tells someone they were added to a required group, and opens the group', () => {
    const notification = notificationFixture(1, {
      kind: 'required_group_added',
      postId: null,
      excerpt: null
    });
    const item = notificationItem(notification);

    expect(sentence('required_group_added')).toBe(
      'Theo Mensah added you to the required group Design'
    );
    expect(item.href).toBe(`/groups/${notification.group?.id}`);
    expect(item.excerpt).toBeUndefined();
  });

  it('tells a secret group’s members an owner or admin joined it, and opens the group', () => {
    const notification = notificationFixture(1, {
      kind: 'org_admin_joined',
      postId: null,
      commentId: null,
      excerpt: null
    });
    const item = notificationItem(notification);

    expect(sentence('org_admin_joined')).toBe(
      'Theo Mensah used their admin rights to join Design'
    );
    expect(item).toMatchObject({
      actorName: 'Theo Mensah',
      action: 'used their admin rights to join',
      target: 'Design',
      // The row's picture is who joined.
      actorId: notification.actor?.id,
      href: `/groups/${notification.group?.id}`
    });
    expect(item.excerpt).toBeUndefined();
  });

  it('still says who and where for a kind added to the server since this was built', () => {
    expect(sentence('post_reaction' as NotificationKind)).toBe('Theo Mensah was active in Design');
  });

  it('opens the post for a kind added since, even one about a comment', () => {
    // What its comment stands for isn't known, so it doesn't open the comment.
    const item = notificationItem(
      notificationFixture(1, {
        kind: 'post_reaction' as NotificationKind,
        commentId: commentId(9),
        commentParentId: commentId(7)
      })
    );

    expect(item.href).toBe(`/posts/${postId(1)}`);
  });

  it('carries the actor’s account ID, so their initials have their own colour, and their photo', () => {
    const notification = notificationFixture(1);
    const withActorPhoto = notificationFixture(2, {actor: withPhoto(notification.actor!, 5)});

    expect(notificationItem(notification)).toMatchObject({
      actorName: notification.actor?.displayName,
      actorId: notification.actor?.id,
      actorPhoto: null
    });
    expect(notificationItem(withActorPhoto).actorPhoto).toEqual(personPhoto(5));
  });

  it('keeps the excerpt, the time and whether it’s been read', () => {
    const unread = notificationItem(notificationFixture(1, {excerpt: 'Launch on Friday?'}));
    const read = notificationItem(
      notificationFixture(2, {excerpt: null, readAt: '2027-01-01T09:00:00Z'})
    );

    expect(unread).toMatchObject({
      id: notificationFixture(1).id,
      excerpt: 'Launch on Friday?',
      createdAt: notificationFixture(1).createdAt,
      isUnread: true
    });
    expect(read.excerpt).toBeUndefined();
    expect(read.isUnread).toBe(false);
  });

  it('opens the post, or the comment on the post’s page', () => {
    const post = notificationItem(notificationFixture(1, {kind: 'post_mention'}));
    const poll = notificationItem(notificationFixture(1, {kind: 'poll_closed'}));
    const comment = notificationItem(
      notificationFixture(1, {kind: 'post_comment', commentId: commentId(7)})
    );
    const reply = notificationItem(
      notificationFixture(1, {
        kind: 'comment_reply',
        commentId: commentId(9),
        commentParentId: commentId(7)
      })
    );

    expect(post.href).toBe(`/posts/${postId(1)}`);
    expect(poll.href).toBe(`/posts/${postId(1)}`);
    expect(comment.href).toBe(`/posts/${postId(1)}?comment=${commentId(7)}`);
    expect(reply.href).toBe(`/posts/${postId(1)}?comment=${commentId(7)}&reply=${commentId(9)}`);
  });
  it('tells a reporter what came of their report, naming nobody', () => {
    const item = notificationItem(
      notificationFixture(1, {
        kind: 'report_resolved',
        actor: null,
        postId: null,
        commentId: null,
        excerpt: null,
        moderation: {contentKind: 'comment', outcome: 'removed', contentGone: false}
      })
    );

    // No name: the row shows the generic person and starts with what happened.
    expect(item).toMatchObject({
      actorName: '',
      actorId: undefined,
      action: 'Your report was reviewed: the comment was removed',
      target: '',
      excerpt: undefined
    });
    // Nothing to open: choosing it marks it read where the reader is.
    expect(item.href).toBe('/notifications');
  });

  it('tells a reporter when there was nothing left to remove', () => {
    const item = notificationItem(
      notificationFixture(1, {
        kind: 'report_resolved',
        actor: null,
        postId: null,
        excerpt: null,
        moderation: {contentKind: 'post', outcome: 'removed', contentGone: true}
      })
    );

    expect(item.action).toBe('Your report was reviewed: the post is no longer there');
    expect(item.href).toBe('/notifications');
  });

  it('opens a dismissed report the reporter can still read, with its excerpt', () => {
    const item = notificationItem(
      notificationFixture(1, {
        kind: 'report_resolved',
        actor: null,
        commentId: commentId(9),
        commentParentId: commentId(7),
        excerpt: 'A sharp reply',
        moderation: {contentKind: 'comment', outcome: 'dismissed', contentGone: false}
      })
    );

    expect(item.action).toBe('Your report was reviewed: no action was needed');
    expect(item.href).toBe(`/posts/${postId(1)}?comment=${commentId(7)}&reply=${commentId(9)}`);
    expect(item.excerpt).toBe('A sharp reply');
  });

  it('tells an author a moderator removed their post, and where when it can', () => {
    const removed = (group: ReturnType<typeof notificationFixture>['group']) =>
      notificationItem(
        notificationFixture(1, {
          kind: 'content_removed',
          actor: null,
          group,
          postId: null,
          excerpt: null,
          moderation: {contentKind: 'post', outcome: 'removed', contentGone: false}
        })
      );

    expect(removed(notificationFixture(1).group)).toMatchObject({
      actorName: '',
      action: 'A moderator removed your post in',
      target: 'Design',
      href: '/notifications'
    });
    expect(removed(null)).toMatchObject({
      action: 'A moderator removed your post in a group',
      target: ''
    });
  });
});
