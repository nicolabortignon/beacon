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
