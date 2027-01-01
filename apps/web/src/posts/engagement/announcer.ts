// TODO(Aston): promote to apps/web/src/ui/ (B4b has its own in composer/attachments/announcer).

// Tells screen readers about a change that shows nowhere they'd hear it, such as a comment that
// went through, without moving focus: through one polite live region, visually hidden, at the end
// of the page.

/** A new region gets this long before its first message: Safari misses one that comes sooner. */
const FIRST_MESSAGE_MS = 150;
/** After emptying the region, so the same message twice is heard twice. */
const MESSAGE_MS = 50;

let region: HTMLElement | null = null;
let readyAt = 0;
let pending: ReturnType<typeof setTimeout> | undefined;

function liveRegion(): HTMLElement {
  if (region?.isConnected) return region;
  region = document.createElement('div');
  region.dataset.announcer = 'engagement';
  // React Aria keeps regions marked this way heard when a modal hides the rest of the page.
  region.dataset.liveAnnouncer = 'true';
  region.setAttribute('aria-live', 'polite');
  region.setAttribute('aria-atomic', 'true');
  Object.assign(region.style, {
    position: 'absolute',
    width: '1px',
    height: '1px',
    margin: '-1px',
    padding: '0',
    overflow: 'hidden',
    clip: 'rect(0 0 0 0)',
    whiteSpace: 'nowrap',
    border: '0'
  });
  document.body.append(region);
  readyAt = Date.now() + FIRST_MESSAGE_MS;
  return region;
}

/** Says `message` politely: after what the screen reader is saying now, without moving focus. */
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
