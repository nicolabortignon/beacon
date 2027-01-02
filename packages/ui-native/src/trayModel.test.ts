import { colors } from '@beacon/tokens';
import { describe, expect, it, vi } from 'vitest';
import { actionRowAccessibility, actionRowColors, actionRowDetailColors, actionSheetHasSelection, createDeferredAction, scrimColor } from './trayModel';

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

describe('actionRowDetailColors', () => {
  it("sets descriptions in neutral-subdued and the checkmark in the accent colour, as S2's menus do, in both schemes", () => {
    for (const scheme of ['light', 'dark'] as const) {
      const c = colors[scheme];
      expect(actionRowDetailColors(c, { disabled: false, pressed: false })).toEqual({ description: c.neutralSubduedContent, checkmark: c.accentContent });
    }
  });

  it('darkens both a step while the row is pressed', () => {
    const c = colors.light;
    expect(actionRowDetailColors(c, { disabled: false, pressed: true })).toEqual({ description: c.gray[800], checkmark: c.accentContentDown });
  });

  it('greys both out on a disabled row', () => {
    const c = colors.dark;
    expect(actionRowDetailColors(c, { disabled: true, pressed: true })).toEqual({ description: c.disabledContent, checkmark: c.disabledContent });
  });
});

describe('actionSheetHasSelection', () => {
  it('is true once any row says whether it is selected, false or true', () => {
    expect(actionSheetHasSelection([{}, { isSelected: false }])).toBe(true);
    expect(actionSheetHasSelection([{ isSelected: true }])).toBe(true);
  });

  it('is false for a sheet of plain actions, as every sheet was before options', () => {
    expect(actionSheetHasSelection([{}, {}])).toBe(false);
    expect(actionSheetHasSelection([])).toBe(false);
  });
});

describe('actionRowAccessibility', () => {
  it('keeps a plain action a button named by its label, as before', () => {
    expect(actionRowAccessibility({ label: 'Delete post', accessibilityHint: 'Asks you to confirm first' })).toEqual({
      role: 'button',
      label: 'Delete post',
      hint: 'Asks you to confirm first',
      state: { disabled: false },
    });
    expect(actionRowAccessibility({ label: 'Copy link', disabled: true })).toEqual({ role: 'button', label: 'Copy link', hint: undefined, state: { disabled: true } });
  });

  it('makes an option a radio button, selected or not', () => {
    expect(actionRowAccessibility({ label: 'Engineering', isSelected: true })).toMatchObject({ role: 'radio', state: { disabled: false, selected: true } });
    expect(actionRowAccessibility({ label: 'Sales', isSelected: false, disabled: true })).toMatchObject({ role: 'radio', state: { disabled: true, selected: false } });
  });

  it('reads the description after the label, then any hint, and skips blank ones', () => {
    expect(actionRowAccessibility({ label: 'Engineering', description: '12 people', isSelected: false }).hint).toBe('12 people');
    expect(actionRowAccessibility({ label: 'Archive', description: 'Hides it from the feed', accessibilityHint: 'Asks you to confirm first' }).hint).toBe(
      'Hides it from the feed, Asks you to confirm first',
    );
    expect(actionRowAccessibility({ label: 'Archive', description: '  ' }).hint).toBeUndefined();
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
