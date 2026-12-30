/**
 * Focuses the first field marked invalid inside `container`, so a screen reader reads its label
 * and error message. Returns whether there was one.
 */
export function focusFirstInvalid(container: HTMLElement | null): boolean {
  const field = container?.querySelector<HTMLElement>(
    'input[aria-invalid="true"], textarea[aria-invalid="true"]'
  );
  field?.focus();
  return field != null;
}
