/**
 * Gives every element a size, by default the one the page's content has beside the navigation at
 * 1024px (704 by 800px of window). jsdom has no layout, so elements measure 0 by 0, and S2's
 * CardView lays its cards out from its own width: without a size, it renders no cards at all.
 * React Aria's virtualizer reads these only when they're set on `HTMLElement.prototype` itself.
 *
 * Pair it with `removeElementSizes` after each test:
 *
 *   beforeEach(() => giveElementsASize());
 *   afterEach(removeElementSizes);
 */
export function giveElementsASize({width = 704, height = 800} = {}) {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {configurable: true, get: () => width});
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => height
  });
}

/** Takes the sizes away again: elements measure 0 by 0, as jsdom has them. */
export function removeElementSizes() {
  Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
  Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
}
