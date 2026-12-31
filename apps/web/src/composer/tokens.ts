/*
 * TEMPORARY: replace with `activeTokenAt` from @beacon/core when feature/content lands.
 *
 * The plan has the content track write `activeTokenAt(text, caret)`, returning
 * `{kind: 'mention' | 'hashtag', query, start, end} | null`, for composers. This is a stand-in
 * with the same shape, so switching is a one-line import change.
 */

export interface ActiveToken {
  kind: 'mention' | 'hashtag';
  /** What's typed after the `@` or `#`. */
  query: string;
  /** Where the `@` or `#` is. */
  start: number;
  /** The caret. */
  end: number;
}

/** What may come before a mention or hashtag: the start, whitespace or an opening mark. */
const BOUNDARY = /[\s([{"'“‘«]/u;
const HASHTAG_QUERY = /^(?:\p{L}[\p{L}\p{M}\p{Nd}_]{0,49})?$/u;
/** Names for people search: up to 40 characters and three words, not starting with a space. */
const MENTION_QUERY = /^(?:[^\s@][^@\n]{0,39})?$/u;

/** The mention or hashtag being typed just before `caret`, if any. */
export function activeTokenAt(text: string, caret: number): ActiveToken | null {
  const before = text.slice(0, caret);
  const start = Math.max(before.lastIndexOf('@'), before.lastIndexOf('#'));
  if (start < 0) return null;
  const previous = before[start - 1];
  if (previous !== undefined && !BOUNDARY.test(previous)) return null;
  const query = before.slice(start + 1);
  if (before[start] === '#') {
    return HASHTAG_QUERY.test(query) ? {kind: 'hashtag', query, start, end: caret} : null;
  }
  if (!MENTION_QUERY.test(query) || query.split(' ').length > 3) return null;
  return {kind: 'mention', query, start, end: caret};
}
