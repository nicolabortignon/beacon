import {REPORT_REASON_LABELS, type ModerationCaseSummary, type ReasonCount} from '@beacon/core';
import {Badge} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {Fragment} from 'react';
import {CONTENT_KIND_LABELS} from '../lib/moderation';
import {metaFont} from '../ui/meta' with {type: 'macro'};

type CaseContent = Pick<ModerationCaseSummary, 'contentKind' | 'excerpt'>;

/** What a chat message's case is called: the queue never shows the message itself. */
export const CHAT_MESSAGE_CASE = 'A chat message';

/** A case's name in plain text, for a row's typeahead: "Post: the excerpt", or its kind alone. */
export function caseName({contentKind, excerpt}: CaseContent): string {
  if (contentKind === 'message') return CHAT_MESSAGE_CASE;
  const kind = CONTENT_KIND_LABELS[contentKind];
  return excerpt ? `${kind}: ${excerpt}` : kind;
}

const what = style({display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0});

// The kind is metadata: Geist Mono at a fixed 12px.
const kindLine = style({...metaFont(), color: 'gray-700'});

// An excerpt is someone's words, in whichever direction they run; long words break. It stops after
// two lines with an ellipsis, so a long one doesn't make its row tall: the whole of it stays in the
// page (screen readers and the row's name have all of it), and in its title, on hover.
const excerptLine = style({overflowWrap: 'anywhere', lineClamp: 2});

/**
 * What a case is about: its kind, then the excerpt of what was reported, as text, shown to two
 * lines at most. A chat message's case says only that.
 */
export function CaseWhat({content}: {content: CaseContent}) {
  if (content.contentKind === 'message') return CHAT_MESSAGE_CASE;
  return (
    <span className={what}>
      <span className={kindLine}>{CONTENT_KIND_LABELS[content.contentKind]}</span>
      {content.excerpt && (
        <>
          {' '}
          <span dir="auto" className={excerptLine} title={content.excerpt}>
            {content.excerpt}
          </span>
        </>
      )}
    </span>
  );
}

const badges = style({display: 'flex', flexWrap: 'wrap', gap: 4});

/** "Spam", or "Spam (3)" when several reports gave it. */
export function reasonLabel({reason, count}: ReasonCount): string {
  const label = REPORT_REASON_LABELS[reason];
  return count > 1 ? `${label} (${count})` : label;
}

/**
 * The reasons a case's reports gave, most given first, as S2 badges: categories, so neutral (the
 * playbook's §4.7). A space between them keeps them apart for screen readers.
 */
export function ReasonBadges({reasons}: {reasons: readonly ReasonCount[]}) {
  return (
    <span className={badges}>
      {reasons.map((count, index) => (
        <Fragment key={count.reason}>
          {index > 0 && ' '}
          <Badge variant="neutral" fillStyle="subtle">
            {reasonLabel(count)}
          </Badge>
        </Fragment>
      ))}
    </span>
  );
}
