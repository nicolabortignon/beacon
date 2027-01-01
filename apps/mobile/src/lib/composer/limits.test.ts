import { describe, expect, it } from 'vitest';
import { COMMENT_RULES, NESTING_PROBLEM, ambiguousIndentProblem, checkBody } from './limits';

const mention = (n: number) => `@[P${n}](user:0190a5d0-ac96-774b-bcce-${String(n).padStart(12, '0')})`;

describe('checkBody', () => {
  it('has nothing to post until there is text, and says nothing about it', () => {
    expect(checkBody('  \n\t ')).toMatchObject({ empty: true, problem: null, counter: null });
  });

  it('counts characters as people see them, after trimming', () => {
    expect(checkBody('  👋🏽 hi  ')).toMatchObject({ body: '👋🏽 hi', length: 5, empty: false, problem: null });
  });

  it('shows how many characters are left near the limit, and how many to remove past it', () => {
    expect(checkBody('a'.repeat(18_999)).counter).toBeNull();
    expect(checkBody('a'.repeat(19_000)).counter).toBe('1,000 characters left');
    expect(checkBody('a'.repeat(19_999)).counter).toBe('1 character left');
    const over = checkBody('a'.repeat(20_002));
    expect(over.counter).toBe('2 too many');
    expect(over.problem).toBe('Posts can be up to 20,000 characters. Remove 2 characters to post.');
    expect(checkBody('a'.repeat(20_000)).problem).toBeNull();
  });

  it('refuses more than 50 people or 30 hashtags', () => {
    const fifty = Array.from({ length: 50 }, (_, n) => mention(n)).join(' ');
    expect(checkBody(fifty).problem).toBeNull();
    expect(checkBody(`${fifty} ${mention(50)}`).problem).toBe('You can mention up to 50 people in one post.');
    const tags = (count: number) => Array.from({ length: count }, (_, n) => `#tag${n}`).join(' ');
    expect(checkBody(tags(30)).problem).toBeNull();
    expect(checkBody(tags(31)).problem).toBe('You can use up to 30 hashtags in one post.');
  });

  it('refuses lists and quotes nested 20 levels deep, as the server does', () => {
    // Each list and each of its items is a level: ten lists inside each other make twenty.
    const lists = Array.from({ length: 10 }, (_, depth) => `${'  '.repeat(depth)}- level ${depth + 1}`).join('\n');
    expect(checkBody(lists).problem).toBe('Lists and quotes can nest at most 19 levels deep.');
    expect(checkBody(`${'> '.repeat(20)}x`).problem).toBe(NESTING_PROBLEM);
    expect(checkBody(`${'> '.repeat(19)}x`).problem).toBeNull();
  });

  it('refuses a line readers’ apps could show as code, naming it in the server’s words', () => {
    const because = "Line 2 has extra spaces before a list or quote marker, so it can't be shown reliably. Remove them.";
    expect(checkBody('>> Hello\n    - there\n[r]: https://a.test "x"').problem).toBe(because);
    expect(ambiguousIndentProblem(2)).toBe(because);
    // Lines count in the body as sent, after trimming, as the server counts them.
    expect(checkBody('\n\nIntro\n\n>> Hello\n    - there').problem).toBe(ambiguousIndentProblem(4));
    // A list nested four columns in starts a list item, which every reader shows alike.
    expect(checkBody('- a\n    - b').problem).toBeNull();
    // Nesting too deep is reported first, as the server does.
    expect(checkBody(`${'> '.repeat(20)}deep\n\n>> Hello\n    - there`).problem).toBe(NESTING_PROBLEM);
  });
});

describe('checkBody for comments', () => {
  it('has nothing to send until there is text, as a comment can never be empty', () => {
    expect(checkBody(' \n ', COMMENT_RULES)).toMatchObject({ empty: true, problem: null });
  });

  it('allows up to 8,000 characters and says how many to remove past it', () => {
    expect(checkBody('a'.repeat(8_000), COMMENT_RULES).problem).toBeNull();
    expect(checkBody('a'.repeat(7_000), COMMENT_RULES).counter).toBe('1,000 characters left');
    expect(checkBody('a'.repeat(8_001), COMMENT_RULES)).toMatchObject({
      problem: 'Comments can be up to 8,000 characters. Remove 1 character to send.',
      counter: '1 too many',
    });
  });

  it('refuses more than 50 people or 30 hashtags in one comment', () => {
    const people = Array.from({ length: 51 }, (_, n) => mention(n)).join(' ');
    expect(checkBody(people, COMMENT_RULES).problem).toBe('You can mention up to 50 people in one comment.');
    const tags = Array.from({ length: 31 }, (_, n) => `#tag${n}`).join(' ');
    expect(checkBody(tags, COMMENT_RULES).problem).toBe('You can use up to 30 hashtags in one comment.');
  });

  it('refuses the same nesting and indentation as posts, with the server’s words', () => {
    expect(checkBody(`${'> '.repeat(20)}x`, COMMENT_RULES).problem).toBe(NESTING_PROBLEM);
    expect(checkBody('>> Hello\n    - there', COMMENT_RULES).problem).toBe(ambiguousIndentProblem(2));
  });
});
