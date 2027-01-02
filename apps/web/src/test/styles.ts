/**
 * Whether `element` carries every class of `styles`, a style macro's result (less the classes
 * every style shares). jsdom lays nothing out and tests load no CSS, so layout fixes are checked
 * this way.
 */
export function hasStyle(element: Element | null, styles: string): boolean {
  const classes = styles
    .split(' ')
    .filter(name => name !== '' && !name.startsWith('-macro-static-'));
  return (
    element !== null &&
    classes.length > 0 &&
    classes.every(name => element.classList.contains(name))
  );
}
