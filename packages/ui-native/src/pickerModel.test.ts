import { colors } from '@beacon/tokens';
import { describe, expect, it, vi } from 'vitest';
import {
  PICKER_HINT,
  PICKER_PLACEHOLDER,
  joinSentences,
  pickerAccessibilityHint,
  pickerAccessibilityLabel,
  pickerActions,
  pickerChoice,
  pickerFieldHelp,
  pickerSelectedItem,
  pickerShowsErrorIcon,
  pickerTriggerColors,
  pickerValue,
  type PickerItem,
} from './pickerModel';

type Department = 'all' | 'engineering' | 'sales';

const departments: PickerItem<Department>[] = [
  { id: 'all', label: 'All departments' },
  { id: 'engineering', label: 'Engineering', description: '12 people' },
  { id: 'sales', label: 'Sales', description: '4 people' },
];

describe('pickerSelectedItem', () => {
  it('finds the chosen item', () => {
    expect(pickerSelectedItem(departments, 'sales')?.label).toBe('Sales');
  });

  it('is null when nothing is chosen, or the key matches no item', () => {
    expect(pickerSelectedItem(departments, null)).toBeNull();
    expect(pickerSelectedItem(departments, undefined)).toBeNull();
    expect(pickerSelectedItem(departments, 'marketing' as Department)).toBeNull();
  });
});

describe('pickerValue', () => {
  it("shows the chosen item's label, not its description", () => {
    expect(pickerValue(departments, 'engineering')).toEqual({ text: 'Engineering', isPlaceholder: false });
  });

  it("shows the placeholder when nothing is chosen, S2's \"Select…\" unless one is given", () => {
    expect(pickerValue(departments, null)).toEqual({ text: PICKER_PLACEHOLDER, isPlaceholder: true });
    expect(PICKER_PLACEHOLDER).toBe('Select…');
    expect(pickerValue(departments, null, 'Choose a department')).toEqual({ text: 'Choose a department', isPlaceholder: true });
    expect(pickerValue(departments, null, '  ')).toEqual({ text: PICKER_PLACEHOLDER, isPlaceholder: true });
  });

  it('falls back to the placeholder for a key that is no longer in the list', () => {
    expect(pickerValue(departments, 'marketing' as Department, 'Any')).toEqual({ text: 'Any', isPlaceholder: true });
  });

  it('shows a chosen item’s short label when it has one, while the list keeps the full one', () => {
    const withShort: PickerItem<Department>[] = [{ id: 'all', label: 'All departments', shortLabel: 'All' }, ...departments.slice(1)];
    expect(pickerValue(withShort, 'all')).toEqual({ text: 'All', isPlaceholder: false });
    expect(pickerActions(withShort, 'all', vi.fn())[0]?.label).toBe('All departments');
    expect(pickerValue([{ id: 'all', label: 'All departments', shortLabel: '  ' }], 'all').text).toBe('All departments');
  });
});

describe('pickerFieldHelp', () => {
  it('shows the description on a valid field', () => {
    expect(pickerFieldHelp({ description: 'Whose profiles to show.' })).toEqual({ invalid: false, help: { text: 'Whose profiles to show.', invalid: false } });
    expect(pickerFieldHelp({})).toEqual({ invalid: false, help: null });
  });

  it("makes the field invalid with an error message, as the kit's text fields do, and shows it in place of the description", () => {
    expect(pickerFieldHelp({ description: 'Whose profiles to show.', errorMessage: 'Choose a department.' })).toEqual({
      invalid: true,
      help: { text: 'Choose a department.', invalid: true },
    });
  });

  it("follows S2's isInvalid when it's given", () => {
    // Invalid without a message: the invalid look, with the description under it.
    expect(pickerFieldHelp({ description: 'Whose profiles to show.', isInvalid: true })).toEqual({
      invalid: true,
      help: { text: 'Whose profiles to show.', invalid: false },
    });
    // Explicitly valid: the message waits, and the description shows.
    expect(pickerFieldHelp({ description: 'Whose profiles to show.', errorMessage: 'Choose a department.', isInvalid: false })).toEqual({
      invalid: false,
      help: { text: 'Whose profiles to show.', invalid: false },
    });
  });

  it('ignores a blank error message', () => {
    expect(pickerFieldHelp({ errorMessage: '  ' })).toEqual({ invalid: false, help: null });
    expect(pickerFieldHelp({ errorMessage: null })).toEqual({ invalid: false, help: null });
  });
});

describe('pickerAccessibilityLabel', () => {
  it('names the button with the label and the value, read as one', () => {
    expect(pickerAccessibilityLabel({ label: 'Department', value: 'Engineering' })).toBe('Department, Engineering');
    expect(pickerAccessibilityLabel({ label: 'Department', value: PICKER_PLACEHOLDER })).toBe('Department, Select…');
  });

  it('says a required field is required, after its label, as S2 does', () => {
    expect(pickerAccessibilityLabel({ label: 'Reason', isRequired: true, value: 'Spam' })).toBe('Reason (required), Spam');
  });
});

describe('pickerAccessibilityHint', () => {
  it('says what the button does', () => {
    expect(PICKER_HINT).toBe('Opens a list of options');
    expect(pickerAccessibilityHint(null)).toBe('Opens a list of options');
  });

  it('adds the help under the field as a second sentence', () => {
    expect(pickerAccessibilityHint({ text: 'Choose a department.', invalid: true })).toBe('Opens a list of options. Choose a department.');
    expect(pickerAccessibilityHint({ text: 'Whose profiles to show', invalid: false })).toBe('Opens a list of options. Whose profiles to show');
  });
});

describe('joinSentences', () => {
  it('adds a full stop only where a phrase lacks one, and skips blanks', () => {
    expect(joinSentences(['One', 'Two.', null, '  ', 'Three'])).toBe('One. Two. Three');
    expect(joinSentences(['Really?', 'Yes!', 'Wait…', 'Done'])).toBe('Really? Yes! Wait… Done');
    expect(joinSentences([])).toBe('');
  });
});

describe('pickerChoice', () => {
  it('reports a different option, and nothing for the one already chosen, as S2 does', () => {
    expect(pickerChoice<Department>('all', 'sales')).toBe('sales');
    expect(pickerChoice<Department>(null, 'sales')).toBe('sales');
    expect(pickerChoice<Department>('sales', 'sales')).toBeNull();
  });
});

describe('pickerActions', () => {
  it('lists every option as a row that says whether it is the chosen one, with its description', () => {
    const rows = pickerActions(departments, 'engineering', vi.fn());
    expect(rows.map(({ key, label, description, isSelected }) => ({ key, label, description, isSelected }))).toEqual([
      { key: 'all', label: 'All departments', description: undefined, isSelected: false },
      { key: 'engineering', label: 'Engineering', description: '12 people', isSelected: true },
      { key: 'sales', label: 'Sales', description: '4 people', isSelected: false },
    ]);
  });

  it('marks no row when nothing is chosen, but still makes every row an option', () => {
    const rows = pickerActions(departments, null, vi.fn());
    expect(rows.every((row) => row.isSelected === false)).toBe(true);
  });

  it('passes each icon through', () => {
    const icon = vi.fn(() => null);
    expect(pickerActions([{ id: 'a', label: 'A', icon }], null, vi.fn())[0]?.icon).toBe(icon);
  });

  it('reports the chosen option once pressed, and nothing for the one already chosen', () => {
    const onSelectionChange = vi.fn();
    const rows = pickerActions(departments, 'engineering', onSelectionChange);
    rows[2]?.onPress();
    expect(onSelectionChange).toHaveBeenCalledWith('sales');
    rows[1]?.onPress();
    expect(onSelectionChange).toHaveBeenCalledTimes(1);
  });
});

describe('pickerTriggerColors', () => {
  const idle = { pressed: false, open: false, invalid: false, disabled: false };

  it("is S2's gray-100 button with neutral text and no visible border, in both schemes", () => {
    for (const scheme of ['light', 'dark'] as const) {
      const c = colors[scheme];
      expect(pickerTriggerColors(c, idle)).toEqual({ background: c.gray[100], border: 'transparent', content: c.neutralContent });
    }
  });

  it('turns gray-200 while pressed and while its list is open', () => {
    const c = colors.light;
    expect(pickerTriggerColors(c, { ...idle, pressed: true }).background).toBe(c.gray[200]);
    expect(pickerTriggerColors(c, { ...idle, open: true }).background).toBe(c.gray[200]);
  });

  it('draws a negative border while invalid, a step darker while pressed or open', () => {
    const c = colors.dark;
    expect(pickerTriggerColors(c, { ...idle, invalid: true }).border).toBe(c.negativeBorder);
    expect(pickerTriggerColors(c, { ...idle, invalid: true, pressed: true }).border).toBe(c.negativeBorderFocus);
    expect(pickerTriggerColors(c, { ...idle, invalid: true, open: true }).border).toBe(c.negativeBorderFocus);
  });

  it('takes the disabled fill and text when disabled, and drops the invalid border, as S2 does', () => {
    const c = colors.light;
    expect(pickerTriggerColors(c, { ...idle, disabled: true, invalid: true, pressed: true })).toEqual({
      background: c.disabledBackground,
      border: 'transparent',
      content: c.disabledContent,
    });
  });
});

describe('pickerShowsErrorIcon', () => {
  it("shows S2's alert icon only on an invalid field that isn't disabled", () => {
    expect(pickerShowsErrorIcon({ invalid: true, disabled: false })).toBe(true);
    expect(pickerShowsErrorIcon({ invalid: true, disabled: true })).toBe(false);
    expect(pickerShowsErrorIcon({ invalid: false, disabled: false })).toBe(false);
  });
});
