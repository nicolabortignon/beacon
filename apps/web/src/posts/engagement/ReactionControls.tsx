import {REACTION_EMOJI, type ReactionSummary} from '@beacon/core';
import {Text, ToggleButton} from '@react-spectrum/s2';
import ThumbUpIcon from '@react-spectrum/s2/icons/ThumbUp';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {ReactionTarget} from '../../lib/engagementApi';
import {ChooseReactionButton} from './ReactionPicker';
import {REACTION_LABELS} from './reactions';
import {useReaction} from './useReaction';

const group = style({display: 'flex', alignItems: 'center', gap: 2});

// Emoji take the place of the button's icon, at its size.
const emoji = style<{size: 'S' | 'M'}>({
  fontSize: {size: {S: '[14px]', M: '[18px]'}},
  lineHeight: '[1]'
});

export interface ReactionControlsProps {
  target: ReactionTarget;
  /** The reactions as shown now. */
  summary: ReactionSummary;
  /** Stores a new summary where the page reads it (the query cache). */
  write: (summary: ReactionSummary) => void;
  /** What's reacted to, for screen readers: "the post by Theo Mensah". */
  subject: string;
  size?: 'S' | 'M';
}

/**
 * The reader's reaction: one press likes (or takes back whatever reaction they gave, which the
 * button shows), and "Choose reaction" offers the others. Changes show at once.
 */
export function ReactionControls({
  target,
  summary,
  write,
  subject,
  size = 'M'
}: ReactionControlsProps) {
  const react = useReaction(target, summary, write);
  const value = summary.viewerReaction;
  return (
    <div role="group" aria-label={`React to ${subject}`} className={group}>
      <ToggleButton
        isQuiet
        size={size}
        isSelected={value !== null}
        onChange={() => react(value === null ? 'like' : null)}>
        {value === null ? (
          <ThumbUpIcon />
        ) : (
          <span aria-hidden="true" className={emoji({size})}>
            {REACTION_EMOJI[value]}
          </span>
        )}
        <Text>{REACTION_LABELS[value ?? 'like']}</Text>
      </ToggleButton>
      <ChooseReactionButton value={value} onChange={react} size={size} />
    </div>
  );
}
