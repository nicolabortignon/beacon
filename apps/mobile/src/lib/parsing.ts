// Small helpers for reading API answers defensively. Pure, so they run in Node tests.

/** Missing or null is null; text is text; anything else is malformed (undefined). */
export function nullableText(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' ? value : undefined;
}

/** The entries that parse, or undefined when `value` isn't a list. */
export function parseList<T>(value: unknown, parseItem: (item: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((item: unknown) => {
    const parsed = parseItem(item);
    return parsed === undefined ? [] : [parsed];
  });
}

/** Every entry parsed, or undefined when `value` isn't a list or any entry fails. */
export function parseEvery<T>(value: unknown, parseItem: (item: unknown) => T | undefined): T[] | undefined {
  const parsed = parseList(value, parseItem);
  return parsed !== undefined && Array.isArray(value) && parsed.length === value.length ? parsed : undefined;
}
