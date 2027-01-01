/**
 * MetaButton: a count or a time you can press ("4 comments", "Seen by 3", "2 votes", an audit
 * entry's time), drawn as the metadata around it.
 *
 * - S2 gap (S2 1.9.0): `Button` and `ActionButton` are controls, with a height, padding and a fill
 *   (or a quiet hover fill), and set their text in the sans `ui` font, which grows at the touch
 *   scale. `Link` looks right but is a link, and these open a dialog or show the comments. None
 *   sets its text in Geist Mono at a fixed 12px, Beacon's meta type.
 * - Composes: React Aria `Button`, so it can be the trigger of S2's `DialogTrigger` and
 *   `TooltipTrigger`, and takes the button props (`aria-expanded`, `aria-controls`…).
 * - Tokens: `metaFont()` (Geist Mono 12/16, `ui/meta.ts`); `gray-700`, `gray-900` on hover,
 *   `ButtonText` in forced colours; underlined on hover and keyboard focus; `focusRing()` with the
 *   `sm` radius; no padding, border or fill; no tap highlight, as on S2's own buttons. `styles`
 *   adds layout from the style macro (margins, a minimum height).
 * - Target: what's drawn is one 16px line, but what you can press is at least 24px square (WCAG
 *   2.2 SC 2.5.8) and 44px on touch screens, through `hitArea()` (`ui/hitArea.ts`): a pseudo-element
 *   around the text, so the layout and the focus ring don't move. Inside an ancestor that clips its
 *   overflow (an S2 `TableView` cell), give the button a real `minHeight: 24` through `styles`.
 * - Behaviour: a native button through React Aria. Enter and Space press it; mouse, touch and
 *   keyboard presses all arrive as `onPress`. Screen readers hear its text as its name, or
 *   `aria-label` when that says more ("2 votes for Tea"). The focus ring shows for keyboard focus.
 * - Exit: an S2 text-style button whose font can be set, or an S2 `Link` that acts as a button.
 */
import {mergeStyles} from '@react-spectrum/s2';
import type {StyleString} from '@react-spectrum/s2/style';
import {css, focusRing, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {Ref} from 'react';
import {Button, type ButtonProps} from 'react-aria-components';
import {hitArea} from './hitArea' with {type: 'macro'};
import {metaFont} from './meta' with {type: 'macro'};

const metaButton = style({
  ...focusRing(),
  ...metaFont(),
  // The box the hit area is centred on.
  position: 'relative',
  padding: 0,
  borderStyle: 'none',
  borderRadius: 'sm',
  backgroundColor: 'transparent',
  color: {default: 'gray-700', isHovered: 'gray-900', forcedColors: 'ButtonText'},
  textDecoration: {default: 'none', isHovered: 'underline', isFocusVisible: 'underline'},
  textAlign: 'start',
  cursor: 'default',
  disableTapHighlight: true
});

const target = css(hitArea());

export interface MetaButtonProps extends Omit<ButtonProps, 'className' | 'style'> {
  /** Layout from the style macro, over the button's own: margins, alignment, a minimum height. */
  styles?: StyleString;
  ref?: Ref<HTMLButtonElement>;
}

/** A button that reads as metadata: Geist Mono at 12px, underlined on hover and focus. */
export function MetaButton({styles, ...props}: MetaButtonProps) {
  return (
    <Button
      {...props}
      className={renderProps => `${mergeStyles(metaButton(renderProps), styles)} ${target}`}
    />
  );
}
