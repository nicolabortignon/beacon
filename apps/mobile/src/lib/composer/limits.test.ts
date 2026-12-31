import { describe, expect, it } from 'vitest';
import { checkBody } from './limits';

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
});
