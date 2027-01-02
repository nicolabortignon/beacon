// Beacon's "meta" type, in one place: metadata, counts, times, hints and values are Geist Mono at a
// fixed 12px on a 16px line (Beacon's type rule, docs/ui/spectrum-playbook.md §2.2). S2's own
// `detail-sm` would set them in the text face and grow them to 15px at the touch scale.
//
// This module is a build-time macro, like S2's `focusRing()`. The style macro only accepts values it
// can work out while building, and an object imported from another module isn't one ("Could not
// statically evaluate macro argument"). A macro's result is, so import it with the macro attribute
// and spread it into `style()`:
//
//   import {metaFont} from '../ui/meta' with {type: 'macro'};
//   const time = style({...metaFont(), color: 'gray-700'});
//
// It sets the font only; colour, weight and spacing stay with each style. It runs in Node while
// building, so it must not import anything.

/** Geist Mono at a fixed 12px on a 16px line, to spread into `style()`. */
export function metaFont() {
  return {
    fontFamily: '--beacon-font-mono',
    fontSize: '[12px]',
    lineHeight: '[16px]'
  } as const;
}
