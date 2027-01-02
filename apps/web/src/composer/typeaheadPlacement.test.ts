import {describe, expect, it} from 'vitest';
import {horizontalShift} from './typeaheadPlacement';

describe('horizontalShift', () => {
  it('leaves a menu that fits where it is', () => {
    expect(horizontalShift({left: 40, right: 360}, 1280)).toBe(0);
  });

  it('moves a menu that runs off the right edge back inside, 16px from it', () => {
    // A 320px menu at a caret 300px into a 390px phone screen.
    expect(horizontalShift({left: 300, right: 620}, 390)).toBe(-246);
  });

  it('moves a menu that starts before the left edge inside, as in right-to-left text', () => {
    expect(horizontalShift({left: -100, right: 220}, 390)).toBe(116);
  });

  it('keeps the start of a menu wider than the screen in view', () => {
    // 16px margins on a 320px screen leave 288px; the menu's start stays at 16px.
    expect(horizontalShift({left: 200, right: 520}, 320)).toBe(-184);
  });
});
