// Pure SegmentedControl logic (no React Native runtime imports, so it can be unit-tested in Node).

import type { ColorPalette } from '@beacon/tokens';

export interface SegmentState {
  readonly selected: boolean;
  readonly pressed: boolean;
}

export interface SegmentColors {
  readonly background: string;
  readonly border: string;
  readonly label: string;
}

/** The track the segments sit in: Spectrum 2's gray-100. */
export function segmentTrackColor(c: ColorPalette): string {
  return c.gray[100];
}

/**
 * Spectrum 2 segmented control colours. Selection is neutral, never the accent: the selected
 * segment is the base layer colour (gray-25) inside a 2px gray-900 border, with neutral text. The
 * others are subdued text straight on the track; pressing one moves its fill and text one step
 * along the ramp. Pressing the selected segment does nothing, so it doesn't change.
 */
export function segmentColors(c: ColorPalette, { selected, pressed }: SegmentState): SegmentColors {
  if (selected) return { background: c.gray[25], border: c.gray[900], label: c.neutralContent };
  if (pressed) return { background: c.gray[200], border: 'transparent', label: c.neutralContent };
  return { background: 'transparent', border: 'transparent', label: c.neutralSubduedContent };
}

/**
 * What VoiceOver reads after a segment's name on iOS, "tab, 2 of 3", as it does for tab bar items.
 * React Native gives the `tab` role no iOS trait, so the segment says it itself.
 */
export function segmentPosition(index: number, count: number): string {
  return `tab, ${index + 1} of ${count}`;
}
