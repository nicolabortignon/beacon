// Pure Tray and ActionSheet logic (no React Native runtime imports, so it can be unit-tested in Node).

import type { ColorPalette, ColorScheme } from '@beacon/tokens';
import { combinedLabel, type IconRenderer } from './componentModel';

/**
 * One row of an action sheet, after S2's `MenuItem` (`Menu.tsx` in @react-spectrum/s2 1.9.0): a
 * checkmark when the sheet chooses between options, an icon, the label and a description under it.
 */
export interface ActionSheetAction {
  /** Unique within the sheet. */
  key: string;
  /** A verb phrase in sentence case, e.g. "Delete post"; for an option, its name, e.g. "Engineering". */
  label: string;
  /** A line under the label, in Geist Mono, e.g. "12 people"; screen readers hear it after the label. */
  description?: string;
  /** An icon before the label, drawn in the row's text colour (S2's `Icon` slot). */
  icon?: IconRenderer;
  /**
   * Makes the row an option, and shows S2's checkmark when it's the chosen one. Give every row of a
   * sheet that chooses between options `true` or `false`: the sheet then keeps a column for the
   * checkmark, so the labels line up, and screen readers hear each row as a radio button, selected
   * or not. Leave it out for plain actions.
   */
  isSelected?: boolean;
  /** Shows the label in the negative colour, for actions that delete or remove something. */
  destructive?: boolean;
  disabled?: boolean;
  /** What happens, when the label doesn't say it all, e.g. "Asks you to confirm first". */
  accessibilityHint?: string;
  /** Runs once the sheet has closed and gone, so it can show an alert or navigate. */
  onPress: () => void;
}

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

export interface ActionRowDetailColors {
  /** The description under the label. */
  readonly description: string;
  /** The checkmark on the chosen option. */
  readonly checkmark: string;
}

/**
 * The rest of a row's colours, after S2's menu items: the description in `neutral-subdued`, a step
 * darker while pressed (gray-800, S2's focused description); the checkmark in the accent colour, as
 * S2's menus and pickers draw it, a step darker while pressed. Disabled rows take the disabled colour
 * throughout. The icon takes the label's colour (`actionRowColors`), as S2's icons use `currentColor`.
 */
export function actionRowDetailColors(c: ColorPalette, { disabled, pressed }: { readonly disabled: boolean; readonly pressed: boolean }): ActionRowDetailColors {
  if (disabled) return { description: c.disabledContent, checkmark: c.disabledContent };
  return {
    description: pressed ? c.gray[800] : c.neutralSubduedContent,
    checkmark: pressed ? c.accentContentDown : c.accentContent,
  };
}

/**
 * Whether a sheet chooses between options: some row says whether it's selected. Every row then keeps
 * the checkmark's column, as S2's menus do with a selection mode, so the labels line up.
 */
export function actionSheetHasSelection(actions: readonly Pick<ActionSheetAction, 'isSelected'>[]): boolean {
  return actions.some((action) => action.isSelected !== undefined);
}

export interface ActionRowAccessibility {
  /** `radio` for an option (the row says whether it's selected), `button` for an action. */
  readonly role: 'button' | 'radio';
  readonly label: string;
  readonly hint: string | undefined;
  readonly state: { readonly disabled: boolean; readonly selected?: boolean };
}

/**
 * What screen readers hear for a row: its label, then the description and any hint, as S2 names a
 * menu item by its label and describes it with its description. An option is a radio button that's
 * selected or not (S2's `menuitemradio`, in a menu with single selection); an action is a button.
 */
export function actionRowAccessibility(
  action: Pick<ActionSheetAction, 'label' | 'description' | 'accessibilityHint' | 'disabled' | 'isSelected'>,
): ActionRowAccessibility {
  const hint = combinedLabel([action.description, action.accessibilityHint]);
  const disabled = action.disabled === true;
  const option = action.isSelected !== undefined;
  return {
    role: option ? 'radio' : 'button',
    label: action.label,
    hint: hint === '' ? undefined : hint,
    state: option ? { disabled, selected: action.isSelected === true } : { disabled },
  };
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
