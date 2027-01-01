import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {metaFont} from '../../ui/meta' with {type: 'macro'};

// Styles the engagement pieces share. Counts, times and other metadata are Geist Mono at a fixed
// 12px; everything people read or press as words is Switzer at 14px and up.

/** Metadata text: Geist Mono at 12px. */
export const metadataText = style({
  ...metaFont(),
  color: 'gray-700'
});

/** Emoji drawn beside text at `size`, from the platform's emoji font. */
export const emojiText = style<{size: 'S' | 'M'}>({
  fontSize: {size: {S: '[14px]', M: '[16px]'}},
  lineHeight: '[1]'
});

export const visuallyHidden = style({
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap'
});
