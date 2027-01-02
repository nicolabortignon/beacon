// Pure Toast logic (no React Native runtime imports, so it can be unit-tested in Node): the queue,
// which toasts close themselves and when, what screen readers hear, the colours and icons, where the
// toast sits above the tab bar and the keyboard, and which region draws it when a modal screen
// covers the root one.

import type { ColorPalette } from '@beacon/tokens';
import type { GlyphName } from './Glyph';

/** Spectrum 2's toast variants (S2 calls informative `info`). */
export type ToastVariant = 'neutral' | 'informative' | 'positive' | 'negative';

export interface ToastOptions {
  /** At most one action, a verb: "Try again", "Undo". A toast with an action stays until it's closed. */
  readonly actionLabel?: string;
  readonly onAction?: () => void;
  /** Closes the toast once the action has run. Defaults to true (S2 asks for it with `shouldCloseOnAction`). */
  readonly shouldCloseOnAction?: boolean;
  /** Called once when the toast closes, however it closes. */
  readonly onClose?: () => void;
}

export interface Toast {
  readonly key: string;
  readonly variant: ToastVariant;
  /** A short phrase in sentence case, without a full stop: "Post deleted", "The post wasn't pinned". */
  readonly message: string;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
  readonly shouldCloseOnAction: boolean;
  readonly onClose?: () => void;
}

/** S2's shortest timeout, which Beacon uses for every toast that closes itself. */
export const TOAST_TIMEOUT_MS = 5000;

/**
 * Whether a toast closes itself, as on the web (`lib/toast.ts`) and in S2: confirmations and
 * information go after 5 seconds. Errors stay until they're dismissed (playbook §4.2), and so does
 * any toast with an action, which S2 never times out (WCAG 2.2.1: people need time to reach it).
 */
export function toastStays(toast: Pick<Toast, 'variant' | 'actionLabel'>): boolean {
  return toast.variant === 'negative' || toast.actionLabel !== undefined;
}

/** How long a toast shows before it closes itself, or null when it stays until dismissed. */
export function toastTimeout(toast: Pick<Toast, 'variant' | 'actionLabel'>, timeoutMs = TOAST_TIMEOUT_MS): number | null {
  return toastStays(toast) ? null : Math.max(timeoutMs, TOAST_TIMEOUT_MS);
}

/**
 * What screen readers hear when the toast appears: the message, and for one with an action, where to
 * find it ("Post deleted. Undo at the bottom of the screen."), since the toast itself isn't focused.
 */
export function toastAnnouncement(toast: Pick<Toast, 'message' | 'actionLabel'>): string {
  const message = toast.message.trim();
  if (toast.actionLabel === undefined) return message;
  const stop = /[.!?…]$/.test(message) ? '' : '.';
  return `${message}${stop} ${toast.actionLabel} at the bottom of the screen.`;
}

/** What holds a toast's count: a finger on it, or the app being in the background. */
export type ToastPauseReason = 'touch' | 'background';

/** Timers the queue runs on: the real ones in the app, fake ones in tests. */
export interface ToastScheduler {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  now(): number;
}

const SYSTEM_SCHEDULER: ToastScheduler = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

interface RunningTimer {
  readonly key: string;
  handle: unknown;
  startedAt: number;
  remaining: number;
}

/**
 * The app's toasts, one on screen at a time (S2: not several at once). The newest shows first, as
 * in React Aria's queue: a new toast covers the one showing, which comes back when the new one has
 * gone, so confirmations are never late behind an error that stays. Only the toast on screen counts
 * down, from its full time each time it shows; touching it or leaving the app pauses the count.
 */
export class ToastQueue {
  private queue: Toast[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly announced = new Set<string>();
  private timer: RunningTimer | null = null;
  private readonly pausedFor = new Set<ToastPauseReason>();
  private timeoutMs = TOAST_TIMEOUT_MS;
  private nextKey = 0;
  private readonly scheduler: ToastScheduler;

  constructor(scheduler: ToastScheduler = SYSTEM_SCHEDULER) {
    this.scheduler = scheduler;
  }

  /** The toast on screen, or null. */
  readonly getVisible = (): Toast | null => this.queue[0] ?? null;

  /** Listens for a different toast on screen; returns the unsubscribe function. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /**
   * Shows a toast (at once, over any other) and returns a function that closes it. The same message
   * again replaces the older one, so a failure that repeats doesn't pile up.
   */
  add(variant: ToastVariant, message: string, options: ToastOptions = {}): () => void {
    const key = `toast-${++this.nextKey}`;
    const toast: Toast = {
      key,
      variant,
      message,
      actionLabel: options.actionLabel,
      onAction: options.onAction,
      shouldCloseOnAction: options.shouldCloseOnAction ?? true,
      onClose: options.onClose,
    };
    const repeats = this.queue.filter((t) => t.variant === variant && t.message === message && t.actionLabel === toast.actionLabel);
    this.queue = [toast, ...this.queue.filter((t) => !repeats.includes(t))];
    for (const old of repeats) this.forget(old);
    this.update();
    return () => this.close(key);
  }

  /** Closes a toast, on screen or waiting; closing one that's gone does nothing. */
  close(key: string): void {
    const toast = this.queue.find((t) => t.key === key);
    if (toast === undefined) return;
    this.queue = this.queue.filter((t) => t !== toast);
    this.forget(toast);
    this.update();
  }

  /** Runs the toast's action, and closes it unless it asked to stay. */
  act(key: string): void {
    const toast = this.queue.find((t) => t.key === key);
    if (toast === undefined) return;
    toast.onAction?.();
    if (toast.shouldCloseOnAction) this.close(key);
  }

  /** Closes every toast, as when signing out. */
  clear(): void {
    const toasts = this.queue;
    this.queue = [];
    for (const toast of toasts) this.forget(toast);
    this.update();
  }

  /** Stops the count while the person touches the toast or the app is in the background. */
  pause(reason: ToastPauseReason): void {
    const wasPaused = this.paused;
    this.pausedFor.add(reason);
    const timer = this.timer;
    if (wasPaused || timer === null) return;
    this.scheduler.clearTimeout(timer.handle);
    timer.remaining -= this.scheduler.now() - timer.startedAt;
  }

  /** Carries on counting once nothing holds it: the touch has ended and the app is back. */
  resume(reason: ToastPauseReason): void {
    if (!this.pausedFor.delete(reason) || this.paused) return;
    if (this.timer !== null) this.start(this.timer);
  }

  private get paused(): boolean {
    return this.pausedFor.size > 0;
  }

  /**
   * A longer time for toasts that close themselves, such as Android's accessibility setting "Time to
   * take action"; never less than 5 seconds. Applies from the next toast that shows.
   */
  setTimeoutMs(ms: number): void {
    this.timeoutMs = Math.max(ms, TOAST_TIMEOUT_MS);
  }

  /**
   * What to announce as a toast appears, once per toast: null when it's been said already (it came
   * back after a newer one) or it has closed.
   */
  takeAnnouncement(key: string): string | null {
    const toast = this.queue.find((t) => t.key === key);
    if (toast === undefined || this.announced.has(key)) return null;
    this.announced.add(key);
    return toastAnnouncement(toast);
  }

  private forget(toast: Toast): void {
    this.announced.delete(toast.key);
    toast.onClose?.();
  }

  private update(): void {
    const visible = this.getVisible();
    if (this.timer?.key !== visible?.key) {
      if (this.timer !== null) this.scheduler.clearTimeout(this.timer.handle);
      this.timer = null;
      const timeout = visible === null ? null : toastTimeout(visible, this.timeoutMs);
      if (visible !== null && timeout !== null) {
        this.timer = { key: visible.key, handle: undefined, startedAt: 0, remaining: timeout };
        if (!this.paused) this.start(this.timer);
      }
    }
    for (const listener of [...this.listeners]) listener();
  }

  private start(timer: RunningTimer): void {
    timer.startedAt = this.scheduler.now();
    timer.handle = this.scheduler.setTimeout(() => {
      if (this.timer === timer) this.close(timer.key);
    }, Math.max(0, timer.remaining));
  }
}

/** What ToastProvider gives the app: `useShowToast` and `useClearToasts`. */
export interface ToastControls {
  /** Shows a toast and returns a function that closes it. */
  readonly showToast: (variant: ToastVariant, message: string, options?: ToastOptions) => () => void;
  /** Closes every toast, shown or waiting, as when signing out. */
  readonly clearToasts: () => void;
}

/** The provider's controls over its queue. */
export function toastControls(queue: ToastQueue): ToastControls {
  return {
    showToast: (variant, message, options) => queue.add(variant, message, options),
    clearToasts: () => queue.clear(),
  };
}

/**
 * Which region draws the toasts. The provider's root region does, at the bottom of the window, unless
 * a screen drawn over it (an iOS modal) has claimed them for its own region while it's on show: the
 * latest claim wins, and when it lets go the one before takes over, or the root region again. Only
 * one region draws at a time, so a toast is never on screen, or announced, twice.
 */
export class ToastRegions {
  private claims: readonly symbol[] = [];
  private readonly listeners = new Set<() => void>();

  /** The region that draws the toasts, or null for the root region. */
  readonly getOwner = (): symbol | null => this.claims[this.claims.length - 1] ?? null;

  /** Listens for another region taking the toasts; returns the unsubscribe function. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** A screen's region takes the toasts (back, if it had them before); returns the function that lets go. */
  claim(region: symbol): () => void {
    this.update([...this.claims.filter((claim) => claim !== region), region]);
    return () => this.update(this.claims.filter((claim) => claim !== region));
  }

  private update(claims: readonly symbol[]): void {
    const before = this.getOwner();
    this.claims = claims;
    if (this.getOwner() === before) return;
    for (const listener of [...this.listeners]) listener();
  }
}

/**
 * Whether a stack screen presented this way is drawn over the root toast region, so needs a region of
 * its own (`ScreenToastRegion`). On iOS every modal presentation (`modal`, `fullScreenModal`,
 * `pageSheet`, `formSheet` and the transparent and contained ones) is, and a push (`card`, the
 * default) isn't. Android draws modal screens in the stack, under the root region, so none is.
 */
export function presentationCoversToasts(presentation: string | undefined, os: string): boolean {
  return os === 'ios' && presentation !== undefined && presentation !== 'card';
}

export interface ToastColors {
  readonly background: string;
  /** The text, icon and close button: white on every variant, as in S2. */
  readonly content: string;
}

/** S2's toast backgrounds: neutral-subdued, informative, positive and negative, with white content. */
export function toastColors(c: ColorPalette, variant: ToastVariant): ToastColors {
  const background = {
    neutral: c.neutralSubduedBackground,
    informative: c.informativeBackground,
    positive: c.positiveBackground,
    negative: c.negativeBackground,
  }[variant];
  return { background, content: c.staticWhite };
}

const TOAST_GLYPHS: Readonly<Record<ToastVariant, GlyphName | null>> = {
  neutral: null,
  informative: 'info',
  positive: 'check',
  negative: 'alert',
};

/** S2's icons: info for informative, a triangle for negative, a check for positive; none for neutral. */
export function toastGlyph(variant: ToastVariant): GlyphName | null {
  return TOAST_GLYPHS[variant];
}

export interface ToastActionColors {
  readonly background: string;
  readonly border: string;
  readonly label: string;
}

/** S2's action in a toast: a secondary outline button in static white (Button has no static colour yet, N14). */
export function toastActionColors(c: ColorPalette, pressed: boolean): ToastActionColors {
  return pressed
    ? { background: c.transparentWhite100, border: c.transparentWhite400, label: c.staticWhite }
    : { background: 'transparent', border: c.transparentWhite300, label: c.staticWhite };
}

export interface ToastPlacementInput {
  /** The bottom safe area: the home indicator or the gesture bar. */
  readonly safeAreaBottom: number;
  /** The tab bar's height, including the safe area under it, while one shows. */
  readonly tabBarHeight: number;
  /** The keyboard's height while it's up (iOS: Android makes room by resizing the window). */
  readonly keyboardHeight: number;
  /** The gap between the toast and whatever it sits on. */
  readonly gap: number;
}

/**
 * How far above the bottom of the window the toast sits: clear of the keyboard when it's up, else of
 * the tab bar when there is one, else of the safe area, with S2's 16px gap.
 */
export function toastBottomOffset({ safeAreaBottom, tabBarHeight, keyboardHeight, gap }: ToastPlacementInput): number {
  return Math.max(safeAreaBottom, tabBarHeight, keyboardHeight) + gap;
}

/** S2's toast is at most 336px wide on desktop and 420px on touch (toast-maximum-width, mobile). */
export const TOAST_MAX_WIDTH = 420;
