import { describe, expect, it } from 'vitest';
import { REMOVED_COMMENT_TEXT, removedCommentLabel } from './removedComment';

describe('a comment a moderator removed', () => {
  it('says so in its place', () => {
    expect(REMOVED_COMMENT_TEXT).toBe('Removed by a moderator');
  });

  it('is read with its author and time, then what happened', () => {
    expect(removedCommentLabel({ author: 'Ada Lovelace', replyTo: null, when: '5 minutes ago' })).toBe('Ada Lovelace, 5 minutes ago: Removed by a moderator');
    expect(removedCommentLabel({ author: 'Ada Lovelace', replyTo: 'Grace Hopper', when: '5 minutes ago' })).toBe(
      'Ada Lovelace, reply to Grace Hopper, 5 minutes ago: Removed by a moderator',
    );
    expect(removedCommentLabel({ author: 'Ada Lovelace', replyTo: null, when: null })).toBe('Ada Lovelace: Removed by a moderator');
  });
});
