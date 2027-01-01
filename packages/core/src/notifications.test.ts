import { describe, expect, it } from 'vitest';
import type { components } from '@beacon/api';
import { NOTIFICATION_KINDS, type NotificationKind } from './notifications';

describe('notifications', () => {
  it('lists every kind once', () => {
    // A kind added to the contract and not to the list fails to compile here.
    const everyKind: Record<components['schemas']['NotificationKind'], true> = {
      post_mention: true,
      comment_mention: true,
      post_comment: true,
      comment_reply: true,
      poll_closed: true,
    };
    expect([...NOTIFICATION_KINDS].sort()).toEqual(
      (Object.keys(everyKind) as NotificationKind[]).sort(),
    );
    expect(new Set(NOTIFICATION_KINDS).size).toBe(NOTIFICATION_KINDS.length);
  });
});
