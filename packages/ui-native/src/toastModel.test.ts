import { colors } from '@beacon/tokens';
import { describe, expect, it, vi } from 'vitest';
import { contrastRatio } from './contrast';
import {
  TOAST_TIMEOUT_MS,
  ToastQueue,
  ToastRegions,
  presentationCoversToasts,
  toastActionColors,
  toastAnnouncement,
  toastBottomOffset,
  toastColors,
  toastControls,
  toastGlyph,
  toastStays,
  toastTimeout,
  type ToastScheduler,
  type ToastVariant,
} from './toastModel';

/** A clock the test moves by hand. */
function fakeScheduler() {
  let now = 0;
  let timers: { at: number; callback: () => void; id: number }[] = [];
  let nextId = 0;
  const scheduler: ToastScheduler = {
    setTimeout: (callback, ms) => {
      const id = ++nextId;
      timers.push({ at: now + ms, callback, id });
      return id;
    },
    clearTimeout: (handle) => {
      timers = timers.filter((timer) => timer.id !== handle);
    },
    now: () => now,
  };
  const advance = (ms: number) => {
    const until = now + ms;
    for (;;) {
      const due = timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      timers = timers.filter((timer) => timer !== due);
      now = due.at;
      due.callback();
    }
    now = until;
  };
  return { scheduler, advance };
}

function setup() {
  const clock = fakeScheduler();
  const queue = new ToastQueue(clock.scheduler);
  const message = () => queue.getVisible()?.message ?? null;
  return { queue, advance: clock.advance, message };
}

describe('which toasts stay', () => {
  it('closes confirmations and information after 5 seconds, as the web does', () => {
    for (const variant of ['neutral', 'informative', 'positive'] as const) {
      expect(toastStays({ variant })).toBe(false);
      expect(toastTimeout({ variant })).toBe(TOAST_TIMEOUT_MS);
    }
  });

  it('keeps errors and toasts with an action until they are dismissed', () => {
    expect(toastTimeout({ variant: 'negative' })).toBeNull();
    expect(toastTimeout({ variant: 'positive', actionLabel: 'Undo' })).toBeNull();
  });

  it('never closes sooner than 5 seconds, but can wait longer', () => {
    expect(toastTimeout({ variant: 'neutral' }, 2000)).toBe(5000);
    expect(toastTimeout({ variant: 'neutral' }, 8000)).toBe(8000);
  });
});

describe('toastAnnouncement', () => {
  it('says the message', () => {
    expect(toastAnnouncement({ message: 'Post deleted' })).toBe('Post deleted');
  });

  it('says where the action is, since the toast isn’t focused', () => {
    expect(toastAnnouncement({ message: 'Post deleted', actionLabel: 'Undo' })).toBe('Post deleted. Undo at the bottom of the screen.');
    expect(toastAnnouncement({ message: 'Couldn’t send.', actionLabel: 'Try again' })).toBe('Couldn’t send. Try again at the bottom of the screen.');
  });
});

describe('ToastQueue', () => {
  it('shows a confirmation and closes it after 5 seconds', () => {
    const { queue, advance, message } = setup();
    const onClose = vi.fn();
    queue.add('positive', 'Post deleted', { onClose });
    expect(message()).toBe('Post deleted');
    advance(4999);
    expect(message()).toBe('Post deleted');
    advance(1);
    expect(message()).toBeNull();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps an error until it is closed', () => {
    const { queue, advance, message } = setup();
    const close = queue.add('negative', 'The post wasn’t pinned');
    advance(60_000);
    expect(message()).toBe('The post wasn’t pinned');
    close();
    expect(message()).toBeNull();
  });

  it('keeps a toast with an action, runs the action and then closes it', () => {
    const { queue, advance, message } = setup();
    const onAction = vi.fn();
    queue.add('positive', 'Post deleted', { actionLabel: 'Undo', onAction });
    advance(60_000);
    const visible = queue.getVisible();
    expect(visible?.message).toBe('Post deleted');
    queue.act(visible?.key ?? '');
    expect(onAction).toHaveBeenCalledOnce();
    expect(message()).toBeNull();
  });

  it('keeps the toast after its action when asked to', () => {
    const { queue } = setup();
    queue.add('neutral', 'Link copied', { actionLabel: 'Open', onAction: () => undefined, shouldCloseOnAction: false });
    queue.act(queue.getVisible()?.key ?? '');
    expect(queue.getVisible()?.message).toBe('Link copied');
  });

  it('shows one toast at a time, the newest first, and brings the older one back after', () => {
    const { queue, advance, message } = setup();
    queue.add('negative', 'Couldn’t send the message');
    queue.add('positive', 'Post deleted');
    expect(message()).toBe('Post deleted');
    advance(TOAST_TIMEOUT_MS);
    expect(message()).toBe('Couldn’t send the message');
  });

  it('counts down only the toast on screen, from its full time each time it shows', () => {
    const { queue, advance, message } = setup();
    queue.add('positive', 'Saved');
    advance(3000);
    const closeNewer = queue.add('negative', 'Couldn’t load the group');
    advance(10_000);
    closeNewer();
    expect(message()).toBe('Saved');
    advance(4999);
    expect(message()).toBe('Saved');
    advance(1);
    expect(message()).toBeNull();
  });

  it('replaces an identical toast rather than piling them up', () => {
    const { queue } = setup();
    const first = vi.fn();
    queue.add('negative', 'Couldn’t send', { onClose: first });
    queue.add('negative', 'Couldn’t send');
    expect(first).toHaveBeenCalledOnce();
    queue.close(queue.getVisible()?.key ?? '');
    expect(queue.getVisible()).toBeNull();
  });

  it('pauses the count while touched, then carries on', () => {
    const { queue, advance, message } = setup();
    queue.add('neutral', 'Link copied');
    advance(2000);
    queue.pause('touch');
    advance(30_000);
    expect(message()).toBe('Link copied');
    queue.resume('touch');
    advance(2999);
    expect(message()).toBe('Link copied');
    advance(1);
    expect(message()).toBeNull();
  });

  it('stays paused until the touch has ended and the app is back', () => {
    const { queue, advance, message } = setup();
    queue.add('neutral', 'Link copied');
    queue.pause('touch');
    queue.pause('background');
    queue.resume('touch');
    advance(30_000);
    expect(message()).toBe('Link copied');
    queue.resume('background');
    advance(TOAST_TIMEOUT_MS);
    expect(message()).toBeNull();
  });

  it('starts a toast that arrives while paused once resumed', () => {
    const { queue, advance, message } = setup();
    queue.pause('background');
    queue.add('neutral', 'Link copied');
    advance(30_000);
    expect(message()).toBe('Link copied');
    queue.resume('background');
    advance(TOAST_TIMEOUT_MS);
    expect(message()).toBeNull();
  });

  it('waits longer when the person’s accessibility settings ask for it, never less than 5 seconds', () => {
    const { queue, advance, message } = setup();
    queue.setTimeoutMs(1000);
    queue.add('neutral', 'Saved');
    advance(TOAST_TIMEOUT_MS);
    expect(message()).toBeNull();
    queue.setTimeoutMs(20_000);
    queue.add('neutral', 'Saved again');
    advance(19_999);
    expect(message()).toBe('Saved again');
    advance(1);
    expect(message()).toBeNull();
  });

  it('tells listeners when the toast on screen changes, and stops when unsubscribed', () => {
    const { queue } = setup();
    const listener = vi.fn();
    const unsubscribe = queue.subscribe(listener);
    const close = queue.add('neutral', 'Saved');
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    close();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('announces each toast once, not again when it comes back', () => {
    const { queue, advance } = setup();
    const visibleKey = () => queue.getVisible()?.key ?? '';
    queue.add('negative', 'Couldn’t send', { actionLabel: 'Try again', onAction: () => undefined });
    const error = visibleKey();
    expect(queue.takeAnnouncement(error)).toBe('Couldn’t send. Try again at the bottom of the screen.');
    expect(queue.takeAnnouncement(error)).toBeNull();
    queue.add('positive', 'Post deleted');
    expect(queue.takeAnnouncement(visibleKey())).toBe('Post deleted');
    advance(TOAST_TIMEOUT_MS);
    expect(visibleKey()).toBe(error);
    expect(queue.takeAnnouncement(error)).toBeNull();
  });

  it('announces nothing for a toast that has already closed', () => {
    const { queue } = setup();
    const close = queue.add('positive', 'Saved');
    const key = queue.getVisible()?.key ?? '';
    close();
    expect(queue.takeAnnouncement(key)).toBeNull();
  });

  it('announces a repeated failure again', () => {
    const { queue } = setup();
    queue.add('negative', 'Couldn’t send');
    queue.takeAnnouncement(queue.getVisible()?.key ?? '');
    queue.add('negative', 'Couldn’t send');
    expect(queue.takeAnnouncement(queue.getVisible()?.key ?? '')).toBe('Couldn’t send');
  });

  it('closes everything at once, telling each toast', () => {
    const { queue } = setup();
    const onClose = vi.fn();
    queue.add('negative', 'A', { onClose });
    queue.add('negative', 'B', { onClose });
    queue.clear();
    expect(queue.getVisible()).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('ignores closing a toast that has already gone', () => {
    const { queue } = setup();
    const onClose = vi.fn();
    const close = queue.add('neutral', 'Saved', { onClose });
    close();
    close();
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('toastControls', () => {
  it('shows toasts on the provider’s queue, with a function that closes each', () => {
    const { queue, message } = setup();
    const { showToast } = toastControls(queue);
    const close = showToast('positive', 'Post deleted.', { actionLabel: 'Undo', onAction: () => undefined });
    expect(queue.getVisible()).toMatchObject({ variant: 'positive', message: 'Post deleted.', actionLabel: 'Undo' });
    close();
    expect(message()).toBeNull();
  });

  it('clears the queue, the toast on screen and those waiting, so signing out leaves none behind', () => {
    const { queue, advance, message } = setup();
    const { showToast, clearToasts } = toastControls(queue);
    const onClose = vi.fn();
    showToast('negative', 'The post wasn’t pinned.', { onClose });
    showToast('positive', 'Post deleted.', { onClose });
    clearToasts();
    expect(message()).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(2);
    // Nothing comes back, and no timer closes anything later.
    advance(TOAST_TIMEOUT_MS * 2);
    expect(message()).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('toast look', () => {
  const variants: ToastVariant[] = ['neutral', 'informative', 'positive', 'negative'];

  it('puts white text on S2’s backgrounds, readable in both themes', () => {
    for (const palette of [colors.light, colors.dark]) {
      for (const variant of variants) {
        const { background, content } = toastColors(palette, variant);
        expect(content).toBe(palette.staticWhite);
        expect(contrastRatio(background, content)).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(toastColors(colors.light, 'neutral').background).toBe(colors.light.neutralSubduedBackground);
  });

  it('gives every variant but neutral an icon, so colour isn’t the only sign', () => {
    expect(variants.map(toastGlyph)).toEqual([null, 'info', 'check', 'alert']);
  });

  it('outlines the action in translucent white, a step stronger when pressed', () => {
    expect(toastActionColors(colors.light, false)).toEqual({ background: 'transparent', border: colors.light.transparentWhite300, label: colors.light.staticWhite });
    expect(toastActionColors(colors.light, true)).toMatchObject({ background: colors.light.transparentWhite100, border: colors.light.transparentWhite400 });
  });
});

describe('toastBottomOffset', () => {
  it('sits 16px above the safe area on a screen without a tab bar', () => {
    expect(toastBottomOffset({ safeAreaBottom: 34, tabBarHeight: 0, keyboardHeight: 0, gap: 16 })).toBe(50);
  });

  it('sits above the tab bar, which already includes the safe area', () => {
    expect(toastBottomOffset({ safeAreaBottom: 34, tabBarHeight: 83, keyboardHeight: 0, gap: 16 })).toBe(99);
  });

  it('sits above the keyboard when it’s up', () => {
    expect(toastBottomOffset({ safeAreaBottom: 34, tabBarHeight: 83, keyboardHeight: 336, gap: 16 })).toBe(352);
  });
});

describe('ToastRegions', () => {
  it('lets the root region draw while no screen has claimed the toasts', () => {
    const regions = new ToastRegions();
    expect(regions.getOwner()).toBeNull();
  });

  it('hands the toasts to a modal screen’s region while it has them, and back to the root after', () => {
    const regions = new ToastRegions();
    const compose = Symbol('compose');
    const release = regions.claim(compose);
    expect(regions.getOwner()).toBe(compose);
    release();
    expect(regions.getOwner()).toBeNull();
  });

  it('gives them to the latest claim, and back to the one before when it lets go', () => {
    const regions = new ToastRegions();
    const first = Symbol('first');
    const second = Symbol('second');
    regions.claim(first);
    const releaseSecond = regions.claim(second);
    expect(regions.getOwner()).toBe(second);
    releaseSecond();
    expect(regions.getOwner()).toBe(first);
  });

  it('keeps them where they are when an earlier claim lets go, and moves them to one that claims again', () => {
    const regions = new ToastRegions();
    const first = Symbol('first');
    const second = Symbol('second');
    const releaseFirst = regions.claim(first);
    regions.claim(second);
    regions.claim(first);
    expect(regions.getOwner()).toBe(first);
    releaseFirst();
    expect(regions.getOwner()).toBe(second);
  });

  it('ignores letting go twice', () => {
    const regions = new ToastRegions();
    const first = Symbol('first');
    const second = Symbol('second');
    regions.claim(first);
    const releaseSecond = regions.claim(second);
    releaseSecond();
    releaseSecond();
    expect(regions.getOwner()).toBe(first);
  });

  it('tells listeners only when another region draws, and stops when unsubscribed', () => {
    const regions = new ToastRegions();
    const listener = vi.fn();
    const unsubscribe = regions.subscribe(listener);
    const first = Symbol('first');
    const second = Symbol('second');
    const releaseFirst = regions.claim(first);
    expect(listener).toHaveBeenCalledTimes(1);
    regions.claim(first);
    expect(listener).toHaveBeenCalledTimes(1);
    const releaseSecond = regions.claim(second);
    expect(listener).toHaveBeenCalledTimes(2);
    releaseFirst();
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    releaseSecond();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('never announces a toast again when another region takes it over', () => {
    const { queue } = setup();
    const regions = new ToastRegions();
    queue.add('negative', 'Couldn’t send', { actionLabel: 'Try again', onAction: () => undefined });
    const key = queue.getVisible()?.key ?? '';
    // The root region shows it first and says it…
    expect(queue.takeAnnouncement(key)).toBe('Couldn’t send. Try again at the bottom of the screen.');
    // …then a modal screen opens over it, and its own region shows the same toast, silently.
    const release = regions.claim(Symbol('compose'));
    expect(queue.takeAnnouncement(key)).toBeNull();
    // Closing it gives the toast back to the root region, silently too.
    release();
    expect(queue.takeAnnouncement(key)).toBeNull();
  });
});

describe('presentationCoversToasts', () => {
  it('is true for every modal presentation on iOS, which draws over the app’s root view', () => {
    for (const presentation of ['modal', 'fullScreenModal', 'pageSheet', 'formSheet', 'transparentModal', 'containedModal', 'containedTransparentModal']) {
      expect(presentationCoversToasts(presentation, 'ios')).toBe(true);
    }
  });

  it('is false for a screen pushed onto the stack', () => {
    expect(presentationCoversToasts(undefined, 'ios')).toBe(false);
    expect(presentationCoversToasts('card', 'ios')).toBe(false);
  });

  it('is false on Android, where modal screens are drawn in the stack, under the root region', () => {
    for (const presentation of [undefined, 'card', 'modal', 'fullScreenModal', 'formSheet', 'transparentModal']) {
      expect(presentationCoversToasts(presentation, 'android')).toBe(false);
    }
  });
});
