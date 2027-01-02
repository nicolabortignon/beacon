// The app's feedback helpers, with React Native and expo-haptics as stand-ins: what's said to screen
// reader users and where their focus goes, the alert for a failure, and haptics that never get in
// the way.

import type { HostInstance } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { announce, focusForScreenReader, hapticTap, showFailure } from './feedback';

const native = vi.hoisted(() => ({ announce: vi.fn(), alert: vi.fn(), sendEvent: vi.fn() }));
const haptics = vi.hoisted(() => ({ impactAsync: vi.fn(), selectionAsync: vi.fn() }));

vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibilityWithOptions: native.announce, sendAccessibilityEvent: native.sendEvent },
  Alert: { alert: native.alert },
}));
vi.mock('expo-haptics', () => ({ ...haptics, ImpactFeedbackStyle: { Medium: 'medium' } }));

afterEach(() => {
  vi.clearAllMocks();
});

describe('announce', () => {
  it('queues the message after anything being said, so announcements don’t cut each other off', () => {
    announce('Comment sent.');
    expect(native.announce).toHaveBeenCalledWith('Comment sent.', { queue: true });
  });
});

describe('focusForScreenReader', () => {
  it('moves screen reader focus to the element, and does nothing without one', () => {
    const field = {} as HostInstance;
    focusForScreenReader(field);
    expect(native.sendEvent).toHaveBeenCalledWith(field, 'focus');
    focusForScreenReader(null);
    focusForScreenReader(undefined);
    expect(native.sendEvent).toHaveBeenCalledOnce();
  });
});

describe('showFailure', () => {
  it('says what failed and why', () => {
    showFailure('Couldn’t delete the comment', { kind: 'network' });
    expect(native.alert).toHaveBeenCalledWith('Couldn’t delete the comment', "Can't reach the server. Check your connection, then try again.", undefined, { cancelable: true });
  });

  it('opens nothing when the session has ended, as sign-in is already showing', () => {
    showFailure('Couldn’t delete the comment', { kind: 'http', status: 401, code: 'unauthorized', title: null, detail: null, fieldErrors: [], retryAfterSeconds: null });
    expect(native.alert).not.toHaveBeenCalled();
  });
});

describe('hapticTap', () => {
  it('taps for opening a picker and ticks for choosing', () => {
    haptics.impactAsync.mockResolvedValue(undefined);
    haptics.selectionAsync.mockResolvedValue(undefined);
    hapticTap('open');
    hapticTap('choose');
    expect(haptics.impactAsync).toHaveBeenCalledWith('medium');
    expect(haptics.selectionAsync).toHaveBeenCalledTimes(1);
  });

  it('ignores devices that can’t give one', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    haptics.selectionAsync.mockRejectedValue(new Error('No haptics'));
    hapticTap('choose');
    await new Promise((resolve) => setTimeout(resolve, 0));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});
