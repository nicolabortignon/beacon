/**
 * Where the app frame switches from the narrow layout (the header and a tab bar along the bottom)
 * to the wide one (a side navigation column, with the notifications link and the account menu in
 * the header): S2's `lg` breakpoint, 1024px.
 *
 * Phones and tablets held upright get the narrow frame, so the page has the whole width: from
 * 768px, a side navigation would leave the page about 500px, which clipped the audit log's columns.
 *
 * Three places switch here and must agree (`frame.test.ts` checks that they do):
 * - `AppShell.tsx`'s style-macro conditions, written `lg`;
 * - this query, for what the shell renders (navigation, header items, where toasts appear);
 * - the tab bar's scroll padding in `styles/global.css`.
 */
export const WIDE_FRAME = '(min-width: 64rem)';

/**
 * Where a page gets a side column beside its main one: S2's `xl` breakpoint, 1280px (Hadar,
 * docs/plans/2027-01-02-hadar-full-width.md). Below it, beside the 240px navigation, a side column
 * would squeeze a main column under its 560px floor; from it, a main column of 608px or more fits
 * beside a side column of at least 320px.
 *
 * What switches here must agree (`frame.test.ts` checks the macro's `xl` against this query):
 * - `PageColumns` in `PageLayout.tsx`: its style-macro conditions, written `xl`, and this query for
 *   `narrowAside="hide"`, which doesn't mount the side column below it;
 * - the chat split view, the conversation list beside the open conversation;
 * - `fillsWindow: 'wide'` in `AppShell.tsx`, a page that fills the window only from here.
 */
export const SIDE_COLUMN = '(min-width: 80rem)';
