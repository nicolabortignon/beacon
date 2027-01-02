// Pure ChatComposer logic (no React Native runtime imports, so it can be unit-tested in Node). The web
// chat composer follows the same rules.

import type { ColorPalette } from '@beacon/tokens';
import { buttonColors, type ButtonState } from './buttonStyle';

export const COMPOSER_PLACEHOLDER = 'Write a message';

/** The Send button's accessible name. */
export const SEND_LABEL = 'Send';

/** The field grows to this many lines, then scrolls. */
export const COMPOSER_MAX_LINES = 6;

/** `onTyping` is called at most once in this many milliseconds. */
export const TYPING_INTERVAL_MS = 3000;

export interface SendConditions {
  /** Attachments are ready to go with the message: it needs no text. */
  readonly hasAttachments?: boolean;
  /** Something must finish first, such as an upload. */
  readonly isBlocked?: boolean;
}

/**
 * Whether Send is enabled: the text is more than whitespace, or attachments are ready to go, and the
 * composer isn't disabled or waiting for something (an upload) to finish.
 */
export function canSend(text: string, isDisabled: boolean, { hasAttachments = false, isBlocked = false }: SendConditions = {}): boolean {
  return !isDisabled && !isBlocked && (hasAttachments || text.trim() !== '');
}

/**
 * The text `onSend` receives: trimmed at both ends, with the line breaks inside kept. Null when there's
 * only whitespace, or `''` when attachments go without text (`allowEmpty`).
 */
export function textToSend(text: string, allowEmpty = false): string | null {
  const trimmed = text.trim();
  return trimmed === '' && !allowEmpty ? null : trimmed;
}

/**
 * The count under the field in the last 10% of `maxLength`: "100 characters left", down to
 * "1 character left" and "0 characters left". Null before then, and without a usable limit. `length`
 * is the text's length in UTF-16 code units, as `TextInput`'s `maxLength` counts.
 */
export function charactersLeftText(length: number, maxLength: number | undefined): string | null {
  if (maxLength === undefined || !Number.isFinite(maxLength) || maxLength <= 0) return null;
  const left = Math.max(0, maxLength - length);
  if (left > maxLength * 0.1) return null;
  return left === 1 ? '1 character left' : `${left} characters left`;
}

export interface TypingThrottle {
  /** Whether a text change at `now` (milliseconds) should call `onTyping`: the first one does, then at most one every 3 seconds. */
  shouldNotify(now: number): boolean;
}

export function createTypingThrottle(intervalMs: number = TYPING_INTERVAL_MS): TypingThrottle {
  let last: number | null = null;
  return {
    shouldNotify(now) {
      if (last !== null && now - last < intervalMs) return false;
      last = now;
      return true;
    },
  };
}

export interface ComposerInputMetrics {
  /** The field's line height. */
  readonly lineHeight: number;
  /** The least padding above and below the text, each. */
  readonly minPaddingVertical: number;
  readonly minTouchTarget: number;
}

export interface ComposerInputHeights {
  /** Padding above and below the text, each: enough to centre one line in the touch target. */
  readonly paddingVertical: number;
  readonly minHeight: number;
  readonly maxHeight: number;
}

/** The field's size: one line at least as tall as the touch target, growing to 6 lines, after which it scrolls. */
export function composerInputHeights({ lineHeight, minPaddingVertical, minTouchTarget }: ComposerInputMetrics): ComposerInputHeights {
  const paddingVertical = Math.max(minPaddingVertical, (minTouchTarget - lineHeight) / 2);
  return {
    paddingVertical,
    minHeight: lineHeight + paddingVertical * 2,
    maxHeight: lineHeight * COMPOSER_MAX_LINES + paddingVertical * 2,
  };
}

export interface SendButtonColors {
  readonly background: string;
  readonly icon: string;
}

/**
 * Send is the view's one accent element (design decision 6): a filled accent circle with a white
 * arrow, as the accent button, one step darker while pressed and grey while disabled.
 */
export function sendButtonColors(c: ColorPalette, state: ButtonState): SendButtonColors {
  const { background, label } = buttonColors(c, 'accent', 'fill', state);
  return { background, icon: label };
}
