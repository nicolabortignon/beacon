// Beacon's one polite announcer. It tells screen readers about a change they wouldn't otherwise
// hear, such as a comment that went through, an upload that finished or an announcement that was
// acknowledged, without moving focus. Every part of the app speaks through the same live region:
// screen readers say a message after whatever they're saying, and a newer message that arrives
// before the last one is spoken replaces it, so a burst of changes is heard as its outcome. (React
// Aria has an announcer like this, but doesn't export it.)

/** A new region gets this long before its first message: Safari misses one that comes sooner. */
const FIRST_MESSAGE_MS = 150;
/** The region is emptied for this long first, so the same message twice is heard twice. */
const MESSAGE_MS = 50;
/**
 * A message is cleared this long after it's said, as React Aria's announcer does, so a screen
 * reader reading to the end of a later page doesn't find it there again.
 */
const CLEAR_AFTER_MS = 7000;

let region: HTMLElement | null = null;
let readyAt = 0;
let pending: ReturnType<typeof setTimeout> | undefined;
let clearing: ReturnType<typeof setTimeout> | undefined;

/** The page's live region, added to the end of the page the first time it's needed. */
function liveRegion(): HTMLElement {
  if (region?.isConnected) return region;
  region = document.createElement('div');
  region.dataset.announcer = 'beacon';
  // React Aria keeps regions marked this way heard when a modal hides the rest of the page.
  region.dataset.liveAnnouncer = 'true';
  region.setAttribute('aria-live', 'polite');
  region.setAttribute('aria-atomic', 'true');
  // Visually hidden, but still read.
  Object.assign(region.style, {
    position: 'absolute',
    width: '1px',
    height: '1px',
    margin: '-1px',
    padding: '0',
    overflow: 'hidden',
    clip: 'rect(0 0 0 0)',
    clipPath: 'inset(50%)',
    whiteSpace: 'nowrap',
    border: '0'
  });
  document.body.append(region);
  readyAt = Date.now() + FIRST_MESSAGE_MS;
  return region;
}

/**
 * Says `message` politely: after whatever the screen reader is saying now, without moving focus.
 * When messages come at once, only the latest is said. Write it as a short sentence in British
 * English, e.g. "Comment posted."
 */
export function announce(message: string): void {
  const node = liveRegion();
  node.textContent = '';
  clearTimeout(pending);
  clearTimeout(clearing);
  pending = setTimeout(
    () => {
      node.textContent = message;
      clearing = setTimeout(() => {
        node.textContent = '';
      }, CLEAR_AFTER_MS);
    },
    Math.max(MESSAGE_MS, readyAt - Date.now())
  );
}

/** Removes the region and drops any message not yet said, as a fresh page would be. For tests. */
export function resetAnnouncer(): void {
  clearTimeout(pending);
  clearTimeout(clearing);
  pending = undefined;
  clearing = undefined;
  region?.remove();
  region = null;
  readyAt = 0;
}
