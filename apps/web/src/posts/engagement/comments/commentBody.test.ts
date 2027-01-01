import {describe, expect, it} from 'vitest';
import {commentBodyProblem} from './commentBody';

const none = {mentions: 0, hashtags: 0};

describe('commentBodyProblem', () => {
  it('accepts a comment within the limits', () => {
    expect(commentBodyProblem('Congratulations, **all**!', none)).toBeNull();
    expect(commentBodyProblem('😀'.repeat(8_000), none)).toBeNull();
  });

  it('asks for something to send', () => {
    expect(commentBodyProblem('', none)).toBe('Write something first.');
    // Nothing that shows, in the server's words.
    expect(commentBodyProblem('\u200b\u200b', none)).toBe('Write something first.');
    expect(commentBodyProblem('\u2800 \u0301', none)).toBe('Write something first.');
  });

  it('counts length in characters, as the server does', () => {
    expect(commentBodyProblem('😀'.repeat(8_001), none)).toBe(
      'Comments can be up to 8,000 characters; this one has 8,001.'
    );
  });

  it('refuses what readers’ apps couldn’t show, in the server’s words', () => {
    const deep = Array.from({length: 20}, (_, level) => `${'  '.repeat(level)}- ${level}`).join(
      '\n'
    );
    expect(commentBodyProblem(deep, none)).toBe('Lists and quotes can nest at most 19 levels deep.');
    expect(commentBodyProblem('>> Hello\n    - there\n[r]: https://a.test "x"', none)).toBe(
      "Line 2 has extra spaces before a list or quote marker, so it can't be shown reliably. Remove them."
    );
  });

  it('limits mentions and hashtags as posts do', () => {
    expect(commentBodyProblem('Hi', {mentions: 51, hashtags: 0})).toBe(
      'You can mention up to 50 people in a comment.'
    );
    expect(commentBodyProblem('Hi', {mentions: 50, hashtags: 31})).toBe(
      'You can use up to 30 different hashtags in a comment.'
    );
    expect(commentBodyProblem('Hi', {mentions: 50, hashtags: 30})).toBeNull();
  });
});
