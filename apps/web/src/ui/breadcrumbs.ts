/**
 * The box around S2 `Breadcrumbs`, which keeps them from widening the page (layout rule 5, WCAG
 * 1.4.10): a profile's reporting line, a moderation case's "Reports › …", a conversation's
 * "Chat › …".
 *
 * S2 1.9.0's Breadcrumbs measure their items with a hidden copy of them all, an `inert` div inside
 * the list. Its `end: 0` doesn't take, so it's as wide as every item side by side, and though
 * nobody sees it, it widened the page: a profile with four people in its reporting line scrolled
 * sideways at every width (501px of page at 390 and 320). S2 doesn't shorten the current item
 * either, so a long one runs past the list. This box clips whatever runs past its sides, and
 * `minWidth: 0` lets it be narrower than that in a flex or grid parent. It clips only sideways, so
 * focus rings above and below the links stay whole (the list's own start margin leaves room for
 * the first link's). What's cut from a long current item is the page's heading, shown whole under
 * it.
 */
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};

export const breadcrumbsBox = style({minWidth: 0, overflowX: 'clip'});
