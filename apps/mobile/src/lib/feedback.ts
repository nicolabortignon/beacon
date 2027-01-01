// Feedback the screens give: what's said to screen reader users, the alert when something fails, and
// haptic taps.

import * as Haptics from 'expo-haptics';
import { AccessibilityInfo, Alert } from 'react-native';
import type { ApiError } from './api';
import { failureDialog } from './messages';

/** Says `message` to screen reader users, after anything already being said. */
export function announce(message: string): void {
  AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });
}

/** An alert saying what failed and why. Nothing opens when the session ended: sign-in is already showing. */
export function showFailure(title: string, error: ApiError): void {
  const dialog = failureDialog(title, error);
  if (dialog !== null) Alert.alert(dialog.title, dialog.message, undefined, { cancelable: true });
}

/** A tap for opening a picker, a tick for choosing, where the device can give one; haptics never get in the way. */
export function hapticTap(kind: 'open' | 'choose'): void {
  const feedback = kind === 'open' ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium) : Haptics.selectionAsync();
  feedback.catch(() => undefined);
}
