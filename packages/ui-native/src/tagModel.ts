// Pure Tag logic (no React Native runtime imports, so it can be unit-tested in Node). Mirrors S2 web's
// removable Tag in a TagGroup.

import type { ColorPalette } from '@beacon/tokens';

export interface TagColors {
  readonly background: string;
  readonly content: string;
}

/**
 * Neutral, as S2's tags: a grey fill that darkens while pressed, never the accent. Disabled (it can't
 * be removed for now), S2's disabled fill and content, pressed or not.
 */
export function tagColors(c: ColorPalette, { pressed, disabled = false }: { pressed: boolean; disabled?: boolean }): TagColors {
  if (disabled) return { background: c.disabledBackground, content: c.disabledContent };
  return { background: pressed ? c.gray[300] : c.gray[200], content: c.neutralContent };
}

/** A removable tag's accessible name: pressing it removes what it stands for ("Remove Ada Lovelace"). */
export function tagRemoveLabel(label: string): string {
  return `Remove ${label}`;
}

/** How far the touch area reaches past a tag `height` tall, so it's at least the platform's touch target. */
export function tagHitSlop(height: number, minTouchTarget: number): number {
  return Math.max(0, Math.ceil((minTouchTarget - height) / 2));
}
