// The composer's mirror of the server's post limits (the plan's "Limits"): 1–20,000 characters
// after trimming, lists and quotes nested at most 19 levels deep, no line indented so that readers'
// apps could show it as code, at most 50 people mentioned and 30 hashtags. The server checks again
// and has the final say. Pure, so it can be unit-tested in Node.

import { POST_LIMITS, extractBeaconMarkdown } from '@beacon/core';
import { prepareBody } from './segments';

/** The remaining-characters count appears once a post is this close to the limit. */
export const COUNTER_THRESHOLD = 1_000;

/** The server's message, word for word, for a body that nests too deep (validation_failed on `body`). */
export const NESTING_PROBLEM = 'Lists and quotes can nest at most 19 levels deep.';

/**
 * The server's message, word for word, for a body whose line `line` is indented so that readers'
 * apps could show it as code and hide or reshape what follows (validation_failed on `body`). The
 * server flags a few more lines than `ambiguousIndentLine` does; its message then comes back as the
 * body's error.
 */
export function ambiguousIndentProblem(line: number): string {
  return `Line ${line} has extra spaces before a list or quote marker, so it can't be shown reliably. Remove them.`;
}

export interface BodyCheck {
  /** The body as it would be sent. */
  readonly body: string;
  /** Characters (code points) in the body. */
  readonly length: number;
  /** Nothing to post yet: Post stays disabled, with no message. */
  readonly empty: boolean;
  /** What stops this body from being posted, in British English. */
  readonly problem: string | null;
  /** "1,000 characters left", shown near the limit. */
  readonly counter: string | null;
}

const number = (value: number) => value.toLocaleString('en-GB');

export function checkBody(source: string): BodyCheck {
  const body = prepareBody(source);
  const length = Array.from(body).length;
  const remaining = POST_LIMITS.maxLength - length;
  // The server counts the same way, with the same rules (beacon-content).
  const { mentions, hashtags, tooDeep, ambiguousIndentLine } = extractBeaconMarkdown(body);
  const counts = { mentions: mentions.length, hashtags: hashtags.length };
  let problem: string | null = null;
  if (remaining < 0) {
    const over = -remaining;
    problem = `Posts can be up to ${number(POST_LIMITS.maxLength)} characters. Remove ${number(over)} ${over === 1 ? 'character' : 'characters'} to post.`;
  } else if (tooDeep) {
    // Before the counts: in a body this deep the parser hides content, so they can fall short of the server's.
    problem = NESTING_PROBLEM;
  } else if (ambiguousIndentLine !== null) {
    // Also before the counts, for the same reason: what follows the line can be hidden.
    problem = ambiguousIndentProblem(ambiguousIndentLine);
  } else if (counts.mentions > POST_LIMITS.maxMentions) {
    problem = `You can mention up to ${POST_LIMITS.maxMentions} people in one post.`;
  } else if (counts.hashtags > POST_LIMITS.maxHashtags) {
    problem = `You can use up to ${POST_LIMITS.maxHashtags} hashtags in one post.`;
  }
  const counter =
    remaining <= COUNTER_THRESHOLD
      ? remaining >= 0
        ? `${number(remaining)} ${remaining === 1 ? 'character' : 'characters'} left`
        : `${number(-remaining)} too many`
      : null;
  return { body, length, empty: length === 0, problem, counter };
}
