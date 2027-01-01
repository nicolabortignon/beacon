/**
 * Where focus goes once a comment has gone (`element` is in it): the next comment, or the one
 * before, or the comment its thread belongs to, or else the comments themselves. Worked out while
 * the comment is still on the page.
 */
export function focusAfterRemoving(element: Element | null): HTMLElement | null {
  const item = element?.closest('li');
  const candidates = [
    item?.nextElementSibling,
    item?.previousElementSibling,
    item?.parentElement?.closest('li')
  ];
  for (const candidate of candidates) {
    const target = candidate?.querySelector<HTMLElement>('a[href], button:not([disabled])');
    if (target) return target;
  }
  return element?.closest<HTMLElement>('section') ?? null;
}
