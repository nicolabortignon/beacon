import { colors, focusRing } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { contrastRatio } from './contrast';
import {
  INITIAL_FOCUS_RING_STATE,
  POINTER_FOCUS_WINDOW_MS,
  createInputModalityStore,
  focusRingStyle,
  focusRingTransition,
  isNavigationKeyPress,
  type FocusRingEvent,
  type FocusRingState,
  type InputModality,
} from './focusRingModel';

const schemes = ['light', 'dark'] as const;

/** Runs events through the model from the initial state, as a control would. */
function run(events: readonly FocusRingEvent[], { textInput = false, modality = 'pointer' as InputModality } = {}) {
  const store = createInputModalityStore(modality);
  let state: FocusRingState = INITIAL_FOCUS_RING_STATE;
  for (const event of events) {
    const next = focusRingTransition(state, event.type === 'focus' ? { ...event, modality: store.get() } : event, textInput);
    state = next.state;
    if (next.modality !== null) store.set(next.modality);
  }
  return { state, modality: store.get() };
}

const focus = (at: number): FocusRingEvent => ({ type: 'focus', at, modality: 'pointer' });
const pointer = (at: number): FocusRingEvent => ({ type: 'pointer', at });
const key = (k: string, modifiers: { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean } = {}): FocusRingEvent => ({
  type: 'key',
  press: { key: k, ...modifiers },
});
const blur: FocusRingEvent = { type: 'blur' };

describe('focusRingTransition: buttons, rows, segments and switches', () => {
  it('shows the ring when focus arrives without a touch (a keyboard, D-pad or switch device), and notes the keyboard', () => {
    expect(run([focus(5000)])).toEqual({ state: { focused: true, visible: true, pointerAt: null }, modality: 'keyboard' });
  });

  it('shows no ring when focus follows a touch on the control', () => {
    const { state, modality } = run([pointer(1000), focus(1050)]);
    expect(state.visible).toBe(false);
    expect(state.focused).toBe(true);
    expect(modality).toBe('pointer');
  });

  it('counts a focus up to the window after the finger lifts as the touch’s', () => {
    expect(run([pointer(1000), pointer(3000), focus(3000 + POINTER_FOCUS_WINDOW_MS)]).state.visible).toBe(false);
    expect(run([pointer(1000), focus(1000 + POINTER_FOCUS_WINDOW_MS + 1)]).state.visible).toBe(true);
  });

  it('hides the ring on a touch and keeps it hidden while focus stays', () => {
    const { state, modality } = run([focus(5000), pointer(6000)]);
    expect(state).toEqual({ focused: true, visible: false, pointerAt: 6000 });
    expect(modality).toBe('pointer');
  });

  it('shows the ring again when a key is pressed after a touch', () => {
    expect(run([focus(5000), pointer(6000), key('ArrowDown')]).state.visible).toBe(true);
    expect(run([focus(5000), pointer(6000), key('Enter')]).state.visible).toBe(true);
  });

  it('keeps the ring through a keyboard activation (Enter or Space): those call onPress, not onPressIn', () => {
    expect(run([focus(5000), key('Enter'), key(' ')]).state.visible).toBe(true);
  });

  it('hides the ring when focus leaves', () => {
    expect(run([focus(5000), blur]).state).toEqual({ focused: false, visible: false, pointerAt: null });
  });

  it('doesn’t draw a ring for a key press while unfocused', () => {
    expect(run([key('Tab')]).state.visible).toBe(false);
  });

  it('ignores shortcuts and modifier keys on their own', () => {
    expect(run([focus(5000), pointer(6000), key('c', { metaKey: true })]).state.visible).toBe(false);
    expect(run([focus(5000), pointer(6000), key('Tab', { ctrlKey: true })]).state.visible).toBe(false);
    expect(run([focus(5000), pointer(6000), key('Shift')]).state.visible).toBe(false);
  });
});

describe('focusRingTransition: text fields', () => {
  it('shows no ring when a tap focuses the field', () => {
    expect(run([pointer(1000), focus(1100)], { textInput: true }).state.visible).toBe(false);
  });

  it('shows no ring when the app focuses the field (autoFocus, Return to the next field) for someone using touch', () => {
    const { state, modality } = run([focus(5000)], { textInput: true });
    expect(state.visible).toBe(false);
    expect(state.focused).toBe(true);
    expect(modality).toBe('pointer');
  });

  it('shows the ring when the field is focused while the person is using a keyboard', () => {
    expect(run([focus(5000)], { textInput: true, modality: 'keyboard' }).state.visible).toBe(true);
  });

  it('shows the ring when Tab arrives at the field, even if the keyboard wasn’t noticed before', () => {
    const { state, modality } = run([focus(5000), key('Tab')], { textInput: true });
    expect(state.visible).toBe(true);
    expect(modality).toBe('keyboard');
  });

  it('doesn’t show the ring for typing or moving the caret', () => {
    for (const k of ['a', 'A', ' ', 'Enter', 'Backspace', 'ArrowLeft']) {
      expect(run([pointer(1000), focus(1100), key(k)], { textInput: true }).state.visible, k).toBe(false);
    }
  });

  it('hides the ring when the field is tapped', () => {
    expect(run([focus(5000), pointer(6000)], { textInput: true, modality: 'keyboard' }).state.visible).toBe(false);
  });
});

describe('the shared modality', () => {
  it('starts as touch, and follows the last touch or keyboard focus across controls', () => {
    const store = createInputModalityStore();
    expect(store.get()).toBe('pointer');
    // Keyboard focus on a button makes the next field the app focuses show its ring.
    const button = focusRingTransition(INITIAL_FOCUS_RING_STATE, focus(5000), false);
    if (button.modality !== null) store.set(button.modality);
    const field = focusRingTransition(INITIAL_FOCUS_RING_STATE, { type: 'focus', at: 5100, modality: store.get() }, true);
    expect(field.state.visible).toBe(true);
    // A touch anywhere in the kit turns it back.
    const touch = focusRingTransition(field.state, pointer(7000), true);
    if (touch.modality !== null) store.set(touch.modality);
    expect(store.get()).toBe('pointer');
  });
});

describe('isNavigationKeyPress', () => {
  it('counts any key on a control, and only Tab in a text field', () => {
    expect(isNavigationKeyPress({ key: 'ArrowRight' }, false)).toBe(true);
    expect(isNavigationKeyPress({ key: 'Tab' }, true)).toBe(true);
    expect(isNavigationKeyPress({ key: 'ArrowRight' }, true)).toBe(false);
  });

  it('never counts shortcuts', () => {
    expect(isNavigationKeyPress({ key: 'Tab', altKey: true }, false)).toBe(false);
    expect(isNavigationKeyPress({ key: 'Meta' }, false)).toBe(false);
  });
});

describe('focusRingStyle', () => {
  it('draws nothing, and takes no space, when the ring is hidden', () => {
    expect(focusRingStyle(colors.light, false)).toEqual({ outlineWidth: 0 });
  });

  it('draws Spectrum 2’s ring: 2px in the focus indicator colour, 2px outside the control', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(focusRingStyle(c, true)).toEqual({
        outlineColor: c.focusIndicator,
        outlineStyle: 'solid',
        outlineWidth: focusRing.thickness,
        outlineOffset: focusRing.gap,
      });
      expect(focusRing).toEqual({ thickness: 2, gap: 2 });
    }
  });

  it('draws it just inside full-width rows, whose containers clip what’s outside', () => {
    expect(focusRingStyle(colors.light, true, 'inside').outlineOffset).toBe(-2);
  });

  it('is at least 3:1 against the page, raised layers and trays, in both schemes (WCAG 2.4.13 and 1.4.11)', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      for (const background of [c.backgroundBase, c.backgroundLayer1, c.backgroundElevated]) {
        expect(contrastRatio(c.focusIndicator, background), `${scheme} on ${background}`).toBeGreaterThanOrEqual(3);
      }
    }
  });
});
