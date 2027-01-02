// S2 gap: Spectrum 2 has no comment or tombstone component (comments are custom, on React Aria and
// the style macro: see CommentItem). Composed like chat's tombstone (ui/chat/ChatThread): S2
// `Link` for the author, React Aria `VisuallyHidden`, a `time`, and the style macro. Considered:
// `InlineAlert` (an alert for each removed comment is too loud, and there's nothing to act on),
// `StatusLight` (the status of an object, not content in a thread) and `IllustratedMessage` (an
// empty state, not an item in a list).
import type {Comment} from '@beacon/core';
import {Link} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {VisuallyHidden} from 'react-aria-components';
import {formatDateTime, formatRelativeTime} from '../../../lib/format';
import {personHref} from '../../../lib/links';
import {PersonAvatar} from '../../../ui/PersonAvatar';
import {metaFont} from '../../../ui/meta' with {type: 'macro'};
import {metadataText} from '../styles';
import {commentAuthorId} from './anchors';

/** What a comment a moderator removed says in its place. */
export const REMOVED_COMMENT_TEXT = 'Removed by a moderator';

const row = style({display: 'flex', alignItems: 'start', gap: 8});

const main = style({display: 'flex', flexDirection: 'column', gap: 4, flexGrow: 1, minWidth: 0});

// A comment's bubble kept as a quiet dashed gray-400 outline with no fill, as chat's tombstones
// are, so it reads as something that was there. In forced colours the outline stays.
const bubble = style({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'start',
  gap: 4,
  paddingX: 12,
  paddingY: 8,
  borderRadius: 'lg',
  borderStyle: 'dashed',
  borderWidth: 1,
  borderColor: {default: 'gray-400', forcedColors: 'ButtonBorder'},
  backgroundColor: 'transparent',
  outlineStyle: {default: 'none', ':focus-visible': 'solid'},
  outlineWidth: 2,
  outlineOffset: 2,
  outlineColor: 'focus-ring'
});

const name = style({font: 'ui', fontWeight: 'bold', margin: 0});

// Metadata: Geist Mono at a fixed 12px, upright, as chat's tombstone line.
const tombstoneLine = style({...metaFont(), color: 'neutral-subdued', margin: 0});

export interface RemovedCommentProps {
  /** A comment with `removedByModerator`: its author and time are all it shows. */
  comment: Comment;
  now: number;
}

/**
 * A comment a moderator removed, in its place: the author's avatar and name, "Removed by a
 * moderator" and when it was written, with nothing to do (no menu, reactions or Reply). Screen
 * readers hear "Ana Lima" (the link to their profile), ", 5 minutes ago:", then "Removed by a
 * moderator"; the visible time repeats it, so it's hidden from them. Its replies stay under it
 * (Comments shows them as for any comment). It can take focus (`data-comment-tombstone`), for
 * when it replaces, live, a comment that had it.
 */
export function RemovedComment({comment, now}: RemovedCommentProps) {
  const {author} = comment;
  const when = formatRelativeTime(comment.createdAt, now);
  return (
    <div className={row}>
      <PersonAvatar name={author.displayName} id={author.id} photo={author.photo} />
      <div className={main}>
        <div className={bubble} tabIndex={-1} data-comment-tombstone="">
          <p id={commentAuthorId(comment.id)} className={name}>
            <Link href={personHref(author.id)} isStandalone isQuiet>
              {author.displayName}
            </Link>
            {/* The time, said here so the name, the time and the words are read together. */}
            <VisuallyHidden elementType="span">{`, ${when}:`}</VisuallyHidden>
          </p>
          <p className={tombstoneLine}>{REMOVED_COMMENT_TEXT}</p>
        </div>
        <time
          dateTime={comment.createdAt}
          title={formatDateTime(comment.createdAt)}
          aria-hidden="true"
          className={metadataText}>
          {when}
        </time>
      </div>
    </div>
  );
}
