import {ToastQueue} from '@react-spectrum/s2';
import {isClientError} from './http';

type Variant = 'positive' | 'negative' | 'info' | 'neutral';

/**
 * The one action a toast may offer (Spectrum: at most one, and never "Dismiss"): "Try again" after
 * a failure, "Undo" after a reversible success.
 */
export interface ToastAction {
  /** The button's label: a verb in sentence case, such as "Try again" or "Undo". */
  actionLabel: string;
  onAction: () => void;
  /** Whether pressing the button closes the toast. Unlike S2's queue, Beacon's default is yes. */
  shouldCloseOnAction?: boolean;
}

const open = new Set<() => void>();

/**
 * Shows a toast through S2's queue (rendered by the ToastContainer in AppRoot), which screen
 * readers announce. Confirmations close themselves after 5 seconds; errors stay until dismissed.
 * A toast with an action stays too, whatever its variant: S2 never times one out, so everyone has
 * time to reach the button (WCAG 2.2.1).
 */
export function toast(variant: Variant, message: string, action?: ToastAction): void {
  const close: () => void = ToastQueue[variant](message, {
    timeout: variant === 'negative' || action ? undefined : 5000,
    ...(action && {
      actionLabel: action.actionLabel,
      onAction: action.onAction,
      shouldCloseOnAction: action.shouldCloseOnAction ?? true
    }),
    onClose: () => open.delete(close)
  });
  open.add(close);
}

/**
 * "Try again" for a failed action's toast, when asking again could succeed: Beacon couldn't be
 * reached, or ran into a problem of its own. The server's refusals (4xx) get no button, as the
 * query client doesn't retry them either: asking again won't change the answer, and the message
 * says what to do instead. `retry` repeats the same request with the same inputs.
 */
export function tryAgain(error: unknown, retry: () => void): ToastAction | undefined {
  return isClientError(error) ? undefined : {actionLabel: 'Try again', onAction: retry};
}

/** Closes every open toast. S2's queue is global, so tests call this between cases. */
export function closeAllToasts(): void {
  for (const close of [...open]) close();
  open.clear();
}
