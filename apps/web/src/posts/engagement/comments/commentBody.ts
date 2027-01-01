import {COMMENT_LIMITS, extractBeaconMarkdown} from '@beacon/core';
import {hasVisibleCharacter} from '../../../lib/text';

const number = (value: number) => value.toLocaleString('en-GB');

/**
 * Why a comment can't be sent as it is, or null. The same checks as a post's body (see
 * composer/Composer.tsx), with a comment's limits; the server's words where it has them.
 */
export function commentBodyProblem(
  body: string,
  {mentions, hashtags}: {mentions: number; hashtags: number}
): string | null {
  // The server's words for a comment with nothing that shows, zero-width spaces only, say.
  if (!hasVisibleCharacter(body)) return 'Write something first.';
  const length = [...body].length;
  if (length > COMMENT_LIMITS.maxLength) {
    return (
      `Comments can be up to ${number(COMMENT_LIMITS.maxLength)} characters; ` +
      `this one has ${number(length)}.`
    );
  }
  const {tooDeep, ambiguousIndentLine} = extractBeaconMarkdown(body);
  if (tooDeep) return 'Lists and quotes can nest at most 19 levels deep.';
  if (ambiguousIndentLine !== null) {
    return (
      `Line ${ambiguousIndentLine} has extra spaces before a list or quote marker, ` +
      `so it can't be shown reliably. Remove them.`
    );
  }
  if (mentions > COMMENT_LIMITS.maxMentions) {
    return `You can mention up to ${COMMENT_LIMITS.maxMentions} people in a comment.`;
  }
  if (hashtags > COMMENT_LIMITS.maxHashtags) {
    return `You can use up to ${COMMENT_LIMITS.maxHashtags} different hashtags in a comment.`;
  }
  return null;
}
