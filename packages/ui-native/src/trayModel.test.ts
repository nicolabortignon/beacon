import { colors } from '@beacon/tokens';
import { describe, expect, it, vi } from 'vitest';
import { actionRowColors, createDeferredAction, scrimColor } from './trayModel';

const idle = { destructive: false, disabled: false, pressed: false };

describe('scrimColor', () => {
  it("is black at Spectrum's overlay opacity: 40% in light, 60% in dark", () => {
    expect(scrimColor('light')).toBe('rgba(0, 0, 0, 0.4)');
    expect(scrimColor('dark')).toBe('rgba(0, 0, 0, 0.6)');
  });
});

describe('actionRowColors', () => {
  it('sets actions in neutral text, and destructive ones in the negative colour, in both schemes', () => {
    for (const scheme of ['light', 'dark'] as const) {
      const c = colors[scheme];
      expect(actionRowColors(c, idle)).toEqual({ background: 'transparent', label: c.neutralContent });
      expect(actionRowColors(c, { ...idle, destructive: true })).toEqual({ background: 'transparent', label: c.negativeContent });
    }
  });

  it('turns a pressed row grey and moves its text one step along the ramp', () => {
    const c = colors.light;
    expect(actionRowColors(c, { ...idle, pressed: true })).toEqual({ background: c.gray[200], label: c.neutralContentDown });
    expect(actionRowColors(c, { ...idle, destructive: true, pressed: true })).toEqual({
      background: c.gray[200],
      label: c.negativeContentDown,
    });
  });

  it('shows disabled rows in the disabled text colour, destructive or not, and ignores presses', () => {
    const c = colors.dark;
    const disabled = { background: 'transparent', label: c.disabledContent };
    expect(actionRowColors(c, { destructive: false, disabled: true, pressed: true })).toEqual(disabled);
    expect(actionRowColors(c, { destructive: true, disabled: true, pressed: false })).toEqual(disabled);
  });
});

function action(disabled = false) {
  return { disabled, onPress: vi.fn() };
}

describe('createDeferredAction', () => {
  it('holds the chosen action until it is run, then runs it exactly once', () => {
    const deferred = createDeferredAction();
    const remove = action();
    expect(deferred.choose(remove)).toBe(true);
    expect(deferred.pending).toBe(true);
    expect(remove.onPress).not.toHaveBeenCalled();

    deferred.run();
    deferred.run();
    expect(remove.onPress).toHaveBeenCalledTimes(1);
    expect(deferred.pending).toBe(false);
  });

  it('ignores further choices while one is waiting, so a double tap runs one action once', () => {
    const deferred = createDeferredAction();
    const first = action();
    const second = action();
    expect(deferred.choose(first)).toBe(true);
    expect(deferred.choose(first)).toBe(false);
    expect(deferred.choose(second)).toBe(false);

    deferred.run();
    expect(first.onPress).toHaveBeenCalledTimes(1);
    expect(second.onPress).not.toHaveBeenCalled();
  });

  it('runs nothing when the sheet closes without a choice, and accepts a choice the next time', () => {
    const deferred = createDeferredAction();
    deferred.run();
    expect(deferred.pending).toBe(false);

    const next = action();
    expect(deferred.choose(next)).toBe(true);
    deferred.run();
    expect(next.onPress).toHaveBeenCalledTimes(1);
  });

  it('never takes a disabled action', () => {
    const deferred = createDeferredAction();
    const disabled = action(true);
    expect(deferred.choose(disabled)).toBe(false);
    expect(deferred.pending).toBe(false);
    deferred.run();
    expect(disabled.onPress).not.toHaveBeenCalled();
  });
});
