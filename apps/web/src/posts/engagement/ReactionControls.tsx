import {REACTION_EMOJI, REACTION_TYPES, type ReactionSummary, type ReactionType} from '@beacon/core';
import {createIcon, type IconProps, Text, ToggleButton} from '@react-spectrum/s2';
import ThumbUpIcon from '@react-spectrum/s2/icons/ThumbUp';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {FunctionComponent, SVGProps} from 'react';
import type {ReactionTarget} from '../../lib/engagementApi';
import {ChooseReactionButton} from './ReactionPicker';
import {REACTION_LABELS} from './reactions';
import {useReaction} from './useReaction';

const group = style({display: 'flex', alignItems: 'center', gap: 2});

/**
 * Each reaction's emoji as an S2 icon (`createIcon`), so it takes the icon's place in the button:
 * S2 lays a toggle button out by its slots, and an emoji in a plain `span` got a row of its own,
 * above the label, spilling out of the button. In the icon slot it sits beside the label, at the
 * icon's size, as the thumb does before anyone reacts. Drawn as text on S2's 20px icon grid.
 */
const EMOJI_ICONS = Object.fromEntries(
  REACTION_TYPES.map(type => {
    function EmojiSvg(props: SVGProps<SVGSVGElement>) {
      return (
        <svg width={20} height={20} viewBox="0 0 20 20" {...props}>
          <text x={10} y={10} fontSize={17} textAnchor="middle" dominantBaseline="central">
            {REACTION_EMOJI[type]}
          </text>
        </svg>
      );
    }
    return [type, createIcon(EmojiSvg)];
  })
) as Record<ReactionType, FunctionComponent<IconProps>>;

export interface ReactionControlsProps {
  target: ReactionTarget;
  /** The reactions as shown now. */
  summary: ReactionSummary;
  /** Stores a new summary where the page reads it (the query cache). */
  write: (summary: ReactionSummary) => void;
  /** What's reacted to, for screen readers: "the post by Theo Mensah". */
  subject: string;
}

/**
 * The reader's reaction: one press likes (or takes back whatever reaction they gave, which the
 * button shows), and "Choose reaction" offers the others. Changes show at once.
 */
export function ReactionControls({target, summary, write, subject}: ReactionControlsProps) {
  const react = useReaction(target, summary, write);
  const value = summary.viewerReaction;
  return (
    <div role="group" aria-label={`React to ${subject}`} className={group}>
      <ToggleButton
        isQuiet
        isSelected={value !== null}
        onChange={() => react(value === null ? 'like' : null)}>
        {value === null ? <ThumbUpIcon /> : <ReactionIcon type={value} />}
        <Text>{REACTION_LABELS[value ?? 'like']}</Text>
      </ToggleButton>
      <ChooseReactionButton value={value} onChange={react} />
    </div>
  );
}

/** The reaction's emoji, in the icon slot of the S2 button around it. */
function ReactionIcon({type}: {type: ReactionType}) {
  const Icon = EMOJI_ICONS[type];
  return <Icon />;
}
