// S2 gap: React Aria's `useFocusRing` for React Native. Decides when a kit control shows Spectrum 2's
// keyboard focus ring; the decisions are in `focusRingModel.ts`.

import { useCallback, useMemo, useRef, useState } from 'react';
import type { BlurEvent, FocusEvent, GestureResponderEvent, KeyDownEvent, KeyUpEvent } from 'react-native';
import {
  INITIAL_FOCUS_RING_STATE,
  createInputModalityStore,
  focusRingTransition,
  type FocusRingEvent,
  type FocusRingState,
} from './focusRingModel';

export { focusRingStyle, type FocusRingPlacement } from './focusRingModel';

/** The last input modality, shared by every kit control in the app. */
const inputModality = createInputModalityStore();

type Handler<E> = ((event: E) => unknown) | null | undefined;

export interface FocusRingOptions {
  /** A text field: it can be focused by the app as well as by the person, so it needs a keyboard to have been used. */
  textInput?: boolean;
  /** The caller's own handlers, called after the ring's. */
  onFocus?: Handler<FocusEvent>;
  onBlur?: Handler<BlurEvent>;
  onPressIn?: Handler<GestureResponderEvent>;
  onPressOut?: Handler<GestureResponderEvent>;
  onKeyDown?: Handler<KeyDownEvent>;
  onKeyUp?: Handler<KeyUpEvent>;
}

export interface FocusRingHandlers {
  onFocus: (event: FocusEvent) => void;
  onBlur: (event: BlurEvent) => void;
  onPressIn: (event: GestureResponderEvent) => void;
  onPressOut: (event: GestureResponderEvent) => void;
  onKeyDown: (event: KeyDownEvent) => void;
  onKeyUp: (event: KeyUpEvent) => void;
}

export interface FocusRing {
  /** Whether the control has keyboard focus, and should draw the ring (`focusRingStyle`). */
  focusVisible: boolean;
  /** Spread onto the Pressable or TextInput. */
  focusProps: FocusRingHandlers;
}

/**
 * Whether a control has keyboard focus (an iPad or Android keyboard, an Android D-pad), so it can draw
 * Spectrum 2's focus ring, but not after a touch. Spread `focusProps` onto the Pressable or TextInput
 * and add `focusRingStyle(colors, focusVisible)` to its style. iOS sends focus events to text fields
 * only; it draws its own highlight on other controls with Full Keyboard Access.
 */
export function useFocusRing({ textInput = false, onFocus, onBlur, onPressIn, onPressOut, onKeyDown, onKeyUp }: FocusRingOptions = {}): FocusRing {
  const state = useRef<FocusRingState>(INITIAL_FOCUS_RING_STATE);
  const [focusVisible, setFocusVisible] = useState(false);

  const send = useCallback(
    (event: FocusRingEvent) => {
      const next = focusRingTransition(state.current, event, textInput);
      state.current = next.state;
      if (next.modality !== null) inputModality.set(next.modality);
      setFocusVisible(next.state.visible);
    },
    [textInput],
  );

  const focusProps = useMemo<FocusRingHandlers>(
    () => ({
      onFocus: (event) => {
        send({ type: 'focus', at: Date.now(), modality: inputModality.get() });
        onFocus?.(event);
      },
      onBlur: (event) => {
        send({ type: 'blur' });
        onBlur?.(event);
      },
      onPressIn: (event) => {
        send({ type: 'pointer', at: Date.now() });
        onPressIn?.(event);
      },
      onPressOut: (event) => {
        send({ type: 'pointer', at: Date.now() });
        onPressOut?.(event);
      },
      onKeyDown: (event) => {
        send({ type: 'key', press: event.nativeEvent });
        onKeyDown?.(event);
      },
      onKeyUp: (event) => {
        send({ type: 'key', press: event.nativeEvent });
        onKeyUp?.(event);
      },
    }),
    [send, onFocus, onBlur, onPressIn, onPressOut, onKeyDown, onKeyUp],
  );

  return { focusVisible, focusProps };
}
