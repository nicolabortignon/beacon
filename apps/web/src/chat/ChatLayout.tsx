/**
 * Chat's layout route (Atria; the split view is from Hadar's plan,
 * docs/plans/2027-01-02-hadar-full-width.md). From 1280px (`SIDE_COLUMN`), the reader's
 * conversations in a 320px pane beside the open conversation, or beside a pane to choose one on
 * `/chat`. Below 1280px, just the page: the Chat page's list, or a conversation on its own.
 * Between 1024 and 1279px the thread alone would be about 400px beside the list, too narrow for
 * bubbles.
 *
 * - S2 gap: S2 1.9.0 has no split view or master-detail layout (`SideNav` is navigation only, and
 *   Spectrum publishes no column grid, playbook §2.3), so the two panes are a flex row from the
 *   style macro, like `PageColumns`.
 * - Composes: a `nav` landmark around `ConversationsPane` (Beacon's `ConversationList`, an S2
 *   `ListView`, with S2 `Button`s), and the router's `Outlet` for the open pane.
 * - Tokens: the list pane is 320 wide (an S2 `Card` at size L, as the side column's least width),
 *   with the page's inset at its start (32, as the page padding from `md`), 4 at its end so its
 *   scrolling doesn't cut off focus rings, then the conversation page's own padding (32); 16 above
 *   and 12 below, as the conversation page.
 * - Behaviour: both panes fill the window (the route's `fillsWindow: 'wide'`, and the
 *   conversation's own `fillsWindow`; see AppShell) and each scrolls by itself: the list pane is
 *   a scrolling region of focusable rows, so the keyboard reaches all of it. It stays mounted, and
 *   scrolled, while the reader moves between conversations. Reading and focus order: the
 *   "Conversations" navigation (its heading, New chat, the list), then the open pane. Exactly one
 *   h1: the pane's "Chat" on `/chat`, the conversation's title beside an open one.
 * - Exit: an S2 split view or master-detail layout.
 */
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {Outlet, useMatch} from '@tanstack/react-router';
import {SIDE_COLUMN} from '../app/frame';
import {useMediaQuery} from '../ui/useMediaQuery';
import {ConversationsPane} from './ConversationsPane';

// Below 1280px a column that only passes the page through, so a conversation still fills the
// window; from 1280px, the list pane beside the open one. It's there at every width so the open
// page keeps its place, and its state, when the window crosses 1280px.
const split = style({
  display: 'flex',
  flexDirection: {default: 'column', xl: 'row'},
  flexGrow: 1,
  minWidth: 0,
  minHeight: 0
});

// Positioned, as the thread's scroller, so anything absolutely positioned inside (visually hidden
// words, marks) scrolls within the pane rather than lengthening the page below the frame.
const listPane = style({
  position: 'relative',
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
  flexShrink: 0,
  width: 320,
  boxSizing: 'content-box',
  paddingStart: 32,
  paddingEnd: 4,
  paddingTop: 16,
  paddingBottom: 12,
  minHeight: 0,
  overflowY: 'auto'
});

const openPane = style({
  display: 'flex',
  flexDirection: 'column',
  flexGrow: 1,
  minWidth: 0,
  minHeight: 0
});

/** Chat's pages, with the conversations beside them from 1280px. */
export function ChatLayout() {
  const isSplit = useMediaQuery(SIDE_COLUMN, false);
  const currentId = useMatch({
    from: '/shell/chat/$id',
    shouldThrow: false,
    select: match => match.params.id
  });
  return (
    <div className={split}>
      {isSplit && (
        <nav aria-label="Conversations" className={listPane}>
          <ConversationsPane currentId={currentId} />
        </nav>
      )}
      <div className={openPane}>
        <Outlet />
      </div>
    </div>
  );
}
