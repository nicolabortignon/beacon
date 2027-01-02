// A pressable area bigger than what's drawn, for small custom controls: at least 24px square
// (WCAG 2.2 SC 2.5.8, layout rule 6) and 44px on touch screens, Beacon's rule for custom controls.
// A `::before` pseudo-element centred on the control grows only past the sides that are shorter
// than that, so the layout, the text and the focus ring stay where they are. S2 grows its drag
// handles' targets the same way (`dnd-utils.tsx` in S2 1.9.0), with the same test for a touch
// screen as the style macro's `touch` condition.
//
// This module is a build-time macro. Pass its result to S2's `css()` macro, and make the control
// `position: 'relative'`, the box the area is centred on:
//
//   import {css, style} from '@react-spectrum/s2/style' with {type: 'macro'};
//   import {hitArea} from './hitArea' with {type: 'macro'};
//   const target = css(hitArea());
//   const control = style({position: 'relative', ...});
//   <Button className={`${control} ${target}`} />
//
// Neighbouring controls closer than the area overlap it, and the one drawn later wins there; an
// ancestor that clips its overflow clips the area too. It runs in Node while building, so it must
// not import anything.

/** CSS for a pressable area at least `min` px square, and `touchMin` px square on touch screens. */
export function hitArea(min = 24, touchMin = 44): string {
  // How far each side moves out: nothing where the control is already long enough.
  const inset = (size: number) => `min(0px, 50% - ${size / 2}px)`;
  return `
  &::before {
    content: "";
    position: absolute;
    inset-block: ${inset(min)};
    inset-inline: ${inset(min)};
  }
  @media not ((hover: hover) and (pointer: fine)) {
    &::before {
      inset-block: ${inset(touchMin)};
      inset-inline: ${inset(touchMin)};
    }
  }
`;
}
