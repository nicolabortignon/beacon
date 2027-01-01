// Beacon's one polite announcer. It tells screen readers about a change they wouldn't otherwise
// hear, such as a comment that went through, an upload that finished or an announcement that was
// acknowledged, without moving focus. Every part of the app speaks through the same live region, so
// messages queue in order instead of competing. (React Aria has an announcer like this, but doesn't
// export it.)

/** A new region gets this long before its first message: Safari misses one that comes sooner. */
const FIRST_MESSAGE_MS = 150;
/** The region is emptied for this long first, so the same message twice is heard twice. */
const MESSAGE_MS = 50;

let region: HTMLElement | null = null;
let readyAt = 0;
let pending: ReturnType<typeof setTimeout> | undefined;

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
  pending = setTimeout(
    () => {
      node.textContent = message;
    },
    Math.max(MESSAGE_MS, readyAt - Date.now())
  );
}
