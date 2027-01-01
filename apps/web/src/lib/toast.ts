import {ToastQueue} from '@react-spectrum/s2';

type Variant = 'positive' | 'negative' | 'info' | 'neutral';

const open = new Set<() => void>();

/**
 * Shows a toast through S2's queue (rendered by the ToastContainer in AppRoot), which screen
 * readers announce. Confirmations close themselves after 5 seconds; errors stay until dismissed.
 */
export function toast(variant: Variant, message: string): void {
  const close: () => void = ToastQueue[variant](message, {
    timeout: variant === 'negative' ? undefined : 5000,
    onClose: () => open.delete(close)
  });
  open.add(close);
}

/** Closes every open toast. S2's queue is global, so tests call this between cases. */
export function closeAllToasts(): void {
  for (const close of [...open]) close();
  open.clear();
}
