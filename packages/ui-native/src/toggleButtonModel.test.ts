import { colors } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { toggleButtonAccessibility, toggleButtonActionResult, toggleButtonBehaviour, toggleButtonColors, toggleButtonPadding } from './toggleButtonModel';

const schemes = ['light', 'dark'] as const;
const idle = { selected: false, pressed: false, disabled: false };

describe('toggleButtonColors', () => {
  it('fills a selected button in the neutral colour with light text, never the accent', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      const selected = toggleButtonColors(c, { ...idle, selected: true });
      expect(selected).toEqual({ background: c.neutralBackground, label: c.gray[25] });
      expect(Object.values(selected)).not.toContain(c.accentBackground);
    }
  });

  it('shows an unselected button on gray-100, or on nothing when quiet, with neutral text', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(toggleButtonColors(c, idle)).toEqual({ background: c.gray[100], label: c.neutralContent });
      expect(toggleButtonColors(c, { ...idle, quiet: true })).toEqual({ background: 'transparent', label: c.neutralContent });
    }
  });

  it('moves a pressed button one step along its ramp', () => {
    const c = colors.light;
    expect(toggleButtonColors(c, { ...idle, pressed: true }).background).toBe(c.gray[200]);
    expect(toggleButtonColors(c, { ...idle, pressed: true, quiet: true }).background).toBe(c.gray[200]);
    expect(toggleButtonColors(c, { ...idle, selected: true, pressed: true }).background).toBe(c.neutralBackgroundDown);
  });

  it('greys a disabled button out, selected or not, and keeps a quiet one unfilled', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(toggleButtonColors(c, { ...idle, disabled: true })).toEqual({ background: c.disabledBackground, label: c.disabledContent });
      expect(toggleButtonColors(c, { ...idle, selected: true, disabled: true, pressed: true })).toEqual({ background: c.disabledBackground, label: c.disabledContent });
      expect(toggleButtonColors(c, { ...idle, disabled: true, quiet: true })).toEqual({ background: 'transparent', label: c.disabledContent });
    }
  });
});

describe('toggleButtonPadding', () => {
  it('keeps the pressable area at the touch target around a smaller visible button', () => {
    expect(toggleButtonPadding({ height: 30, minTouchTarget: 44 })).toBe(7);
    expect(toggleButtonPadding({ height: 30, minTouchTarget: 48 })).toBe(9);
    expect(toggleButtonPadding({ height: 48, minTouchTarget: 44 })).toBe(0);
  });
});

describe('toggleButtonAccessibility', () => {
  it('is a toggle button that says whether it’s on', () => {
    expect(toggleButtonAccessibility({ selected: true, disabled: false })).toEqual({ role: 'togglebutton', state: { checked: true, disabled: false } });
    expect(toggleButtonAccessibility({ selected: false, disabled: true })).toEqual({ role: 'togglebutton', state: { checked: false, disabled: true } });
  });
});

describe('toggleButtonBehaviour', () => {
  it('toggles on a press or a screen reader’s activate, and offers its long press by name', () => {
    const on = toggleButtonBehaviour({ disabled: false, longPressLabel: 'Show who reacted' });
    expect(on).toEqual({ pressDisabled: false, toggles: true, actions: [{ name: 'activate' }, { name: 'longpress', label: 'Show who reacted' }] });
    expect(toggleButtonBehaviour({ disabled: false, longPressLabel: null })).toEqual({ pressDisabled: false, toggles: true, actions: undefined });
  });

  it('keeps a disabled button’s long press (chat’s “Show who reacted”) reachable, by touch and by screen readers, but never toggles', () => {
    expect(toggleButtonBehaviour({ disabled: true, longPressLabel: 'Show who reacted' })).toEqual({
      pressDisabled: false,
      toggles: false,
      actions: [{ name: 'longpress', label: 'Show who reacted' }],
    });
    // With nothing it can do, it's disabled altogether.
    expect(toggleButtonBehaviour({ disabled: true, longPressLabel: null })).toEqual({ pressDisabled: true, toggles: false, actions: undefined });
  });
});

describe('toggleButtonActionResult', () => {
  it('toggles on activate only while enabled, and runs the long press either way', () => {
    expect(toggleButtonActionResult('activate', { disabled: false })).toBe('toggle');
    // A VoiceOver double-tap on a disabled chip doesn't react.
    expect(toggleButtonActionResult('activate', { disabled: true })).toBeNull();
    expect(toggleButtonActionResult('longpress', { disabled: false })).toBe('longpress');
    expect(toggleButtonActionResult('longpress', { disabled: true })).toBe('longpress');
    expect(toggleButtonActionResult('magicTap', { disabled: false })).toBeNull();
  });
});
