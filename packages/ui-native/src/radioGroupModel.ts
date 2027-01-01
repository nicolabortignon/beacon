// Pure RadioGroup logic (no React Native runtime imports, so it can be unit-tested in Node).

export interface RadioGroupOption<T extends string> {
  value: T;
  /** A word or a short phrase, in sentence case, e.g. "Spam". */
  label: string;
  /** A line under the label, e.g. "Selling something, or the same post again and again". */
  description?: string;
  disabled?: boolean;
}

export interface RadioOptionState<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly description: string | undefined;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly invalid: boolean;
}

/**
 * Each radio's state in a group, as S2's RadioGroup passes it down: at most one checked (none while
 * `value` is null), every radio disabled with the group, and every radio invalid with it.
 */
export function radioOptionStates<T extends string>(
  options: readonly RadioGroupOption<T>[],
  { value, disabled, invalid }: { readonly value: T | null; readonly disabled: boolean; readonly invalid: boolean },
): RadioOptionState<T>[] {
  return options.map((option) => ({
    value: option.value,
    label: option.label,
    description: option.description,
    checked: value !== null && option.value === value,
    disabled: disabled || option.disabled === true,
    invalid,
  }));
}
