import { describe, expect, it } from 'vitest';
import { radioOptionStates, type RadioGroupOption } from './radioGroupModel';

type Reason = 'spam' | 'harassment' | 'other';

const reasons: readonly RadioGroupOption<Reason>[] = [
  { value: 'spam', label: 'Spam', description: 'Selling something, or the same post again and again' },
  { value: 'harassment', label: 'Harassment' },
  { value: 'other', label: 'Something else', disabled: true },
];

describe('radioOptionStates', () => {
  it('checks only the chosen option', () => {
    const states = radioOptionStates(reasons, { value: 'harassment', disabled: false, invalid: false });
    expect(states.map((state) => state.checked)).toEqual([false, true, false]);
  });

  it('checks nothing until something is chosen', () => {
    expect(radioOptionStates(reasons, { value: null, disabled: false, invalid: false }).some((state) => state.checked)).toBe(false);
  });

  it('keeps each option’s label, description and own disabled state', () => {
    expect(radioOptionStates(reasons, { value: null, disabled: false, invalid: false })).toEqual([
      { value: 'spam', label: 'Spam', description: 'Selling something, or the same post again and again', checked: false, disabled: false, invalid: false },
      { value: 'harassment', label: 'Harassment', description: undefined, checked: false, disabled: false, invalid: false },
      { value: 'other', label: 'Something else', description: undefined, checked: false, disabled: true, invalid: false },
    ]);
  });

  it('disables every option with the group', () => {
    expect(radioOptionStates(reasons, { value: 'spam', disabled: true, invalid: false }).every((state) => state.disabled)).toBe(true);
  });

  it('marks every option invalid with the group, as S2 does', () => {
    expect(radioOptionStates(reasons, { value: null, disabled: false, invalid: true }).every((state) => state.invalid)).toBe(true);
  });
});
