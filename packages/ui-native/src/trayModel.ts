// Pure Tray and ActionSheet logic (no React Native runtime imports, so it can be unit-tested in Node).

import type { ColorPalette, ColorScheme } from '@beacon/tokens';

/** Spectrum's scrim: black at the `overlay-opacity` token, 40% in light and 60% in dark. */
export function scrimColor(scheme: ColorScheme): string {
  return scheme === 'dark' ? 'rgba(0, 0, 0, 0.6)' : 'rgba(0, 0, 0, 0.4)';
}

export interface ActionRowState {
  readonly destructive: boolean;
  readonly disabled: boolean;
  readonly pressed: boolean;
}

export interface ActionRowColors {
  readonly background: string;
  readonly label: string;
}

/**
 * Colours of an action sheet row, after Spectrum 2's menu items: neutral text, negative for a
 * destructive action. A pressed row turns grey, like a list row, and its text moves one step along
 * the ramp. Disabled rows use the disabled text colour and ignore presses.
 */
export function actionRowColors(c: ColorPalette, { destructive, disabled, pressed }: ActionRowState): ActionRowColors {
  if (disabled) return { background: 'transparent', label: c.disabledContent };
  const background = pressed ? c.gray[200] : 'transparent';
  if (destructive) return { background, label: pressed ? c.negativeContentDown : c.negativeContent };
  return { background, label: pressed ? c.neutralContentDown : c.neutralContent };
}

export interface ChoosableAction {
  readonly disabled?: boolean;
  readonly onPress: () => void;
}

/**
 * The action chosen in an action sheet, held until the sheet has been dismissed: actions often show
 * an alert or navigate, which must wait until the sheet's modal has gone.
 */
export interface DeferredAction<T extends ChoosableAction> {
  /** Whether a chosen action is waiting to run. */
  readonly pending: boolean;
  /**
   * Records the action the person chose. Only the first choice counts until it has run, so a double
   * tap can't choose twice; disabled actions are never taken. Returns whether this choice was taken,
   * in which case the sheet should close.
   */
  choose(action: T): boolean;
  /** Runs the waiting action, if any, and forgets it. Closing without a choice leaves nothing to run. */
  run(): void;
}

export function createDeferredAction<T extends ChoosableAction = ChoosableAction>(): DeferredAction<T> {
  let chosen: T | null = null;
  return {
    get pending() {
      return chosen !== null;
    },
    choose(action) {
      if (chosen !== null || action.disabled === true) return false;
      chosen = action;
      return true;
    },
    run() {
      const action = chosen;
      chosen = null;
      action?.onPress();
    },
  };
}
