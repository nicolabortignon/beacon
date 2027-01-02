// Pure keyboard focus ring logic (no React Native runtime imports, so it can be unit-tested in Node).
//
// S2 gap: Spectrum 2 draws its focus ring (`focusRing()` in the S2 style macro: a 2px
// `focus-indicator-color` outline, 2px from the control) only for keyboard focus, using React Aria's
// `useFocusRing`, which follows the browser's keyboard and pointer events. React Native has no such
// hook and no `:focus-visible`, so the kit decides here when focus came from a keyboard.

import { focusRing, type ColorPalette } from '@beacon/tokens';

/** How the person last moved around the app: by touch (or a pointer), or with a keyboard or D-pad. */
export type InputModality = 'pointer' | 'keyboard';

/**
 * The last modality, shared by every control in the kit. It starts as `pointer`, because phones and
 * tablets are touched first; a key press or keyboard focus on any kit control turns it to `keyboard`,
 * a touch on any kit control turns it back.
 */
export interface InputModalityStore {
  get(): InputModality;
  set(modality: InputModality): void;
}

export function createInputModalityStore(initial: InputModality = 'pointer'): InputModalityStore {
  let current = initial;
  return {
    get: () => current,
    set: (modality) => {
      current = modality;
    },
  };
}

/**
 * A focus that arrives this soon after a touch on the same control came from that touch. Text fields
 * take focus when the finger lifts, which can be well after it went down, so both ends count.
 */
export const POINTER_FOCUS_WINDOW_MS = 1000;

export interface FocusRingState {
  readonly focused: boolean;
  /** Whether the ring is drawn. */
  readonly visible: boolean;
  /** When a touch on this control last began or ended, in milliseconds. */
  readonly pointerAt: number | null;
}

export const INITIAL_FOCUS_RING_STATE: FocusRingState = Object.freeze({ focused: false, visible: false, pointerAt: null });

export interface KeyPress {
  readonly key: string;
  readonly altKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
}

export type FocusRingEvent =
  /** A touch on the control began (`onPressIn`) or ended (`onPressOut`). */
  | { readonly type: 'pointer'; readonly at: number }
  /** The control took focus. `modality` is the shared one at that moment. */
  | { readonly type: 'focus'; readonly at: number; readonly modality: InputModality }
  | { readonly type: 'blur' }
  /** A key went down or up while the control had focus (Android sends these to the focused view). */
  | { readonly type: 'key'; readonly press: KeyPress };

export interface FocusRingTransition {
  readonly state: FocusRingState;
  /** The shared modality to record, or null to leave it as it is. */
  readonly modality: InputModality | null;
}

/**
 * Whether a key press means the person is moving around with the keyboard. Shortcuts (with Cmd, Ctrl
 * or Alt) and modifier keys on their own don't count. In a text field only Tab does: typing after
 * tapping the field isn't keyboard navigation, and the arrows move the caret.
 */
export function isNavigationKeyPress(press: KeyPress, textInput: boolean): boolean {
  if (press.altKey === true || press.ctrlKey === true || press.metaKey === true) return false;
  if (MODIFIER_KEYS.has(press.key)) return false;
  return textInput ? press.key === 'Tab' : true;
}

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn', 'AltGraph']);

/**
 * The ring's next state after an event, and what the shared modality becomes.
 *
 * - A touch on the control hides the ring and records the touch.
 * - Focus within `POINTER_FOCUS_WINDOW_MS` of a touch on the control came from that touch: no ring.
 * - Otherwise, a button, row, segment or switch shows the ring: on a phone or tablet, those only take
 *   focus from a keyboard, a D-pad or a switch device, never from a tap.
 * - A text field can also be focused by the app (`autoFocus`, the next field after Return), so it
 *   shows the ring only when the person was already using a keyboard.
 * - A navigation key while focused shows the ring (after a text field was focused by the app, Tab's
 *   key-up arrives at the new field).
 * - Losing focus hides it.
 */
export function focusRingTransition(state: FocusRingState, event: FocusRingEvent, textInput: boolean): FocusRingTransition {
  switch (event.type) {
    case 'pointer':
      return { state: { ...state, visible: false, pointerAt: event.at }, modality: 'pointer' };
    case 'focus': {
      const fromTouch = state.pointerAt !== null && event.at - state.pointerAt <= POINTER_FOCUS_WINDOW_MS;
      if (fromTouch) return { state: { ...state, focused: true, visible: false }, modality: null };
      if (!textInput) return { state: { ...state, focused: true, visible: true }, modality: 'keyboard' };
      return { state: { ...state, focused: true, visible: event.modality === 'keyboard' }, modality: null };
    }
    case 'blur':
      return { state: { ...state, focused: false, visible: false }, modality: null };
    case 'key':
      if (!isNavigationKeyPress(event.press, textInput)) return { state, modality: null };
      return { state: { ...state, visible: state.focused }, modality: 'keyboard' };
  }
}

/**
 * Where the ring goes: `outside` the control, 2px from its edge (S2's default), or `inside` its edge,
 * for full-width rows whose container clips what's outside it (S2's list rows do the same).
 */
export type FocusRingPlacement = 'outside' | 'inside';

export interface FocusRingStyle {
  readonly outlineWidth: number;
  readonly outlineColor?: string;
  readonly outlineOffset?: number;
  readonly outlineStyle?: 'solid';
}

const NO_RING: FocusRingStyle = Object.freeze({ outlineWidth: 0 });

/**
 * Spectrum 2's focus ring as React Native outline styles: 2px (`focus-indicator-thickness`) in
 * `focus-indicator-color`, 2px (`focus-ring-gap`) outside the control. An outline takes no space, so
 * the ring appearing never moves anything, and it follows the control's corner radius plus the gap.
 */
export function focusRingStyle(c: ColorPalette, visible: boolean, placement: FocusRingPlacement = 'outside'): FocusRingStyle {
  if (!visible) return NO_RING;
  return {
    outlineColor: c.focusIndicator,
    outlineStyle: 'solid',
    outlineWidth: focusRing.thickness,
    outlineOffset: placement === 'outside' ? focusRing.gap : -focusRing.thickness,
  };
}
