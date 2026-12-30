import {Heading} from '@react-spectrum/s2';
import type {ComponentProps} from 'react';

/** id of the current page's level-1 heading. */
export const PAGE_HEADING_ID = 'page-heading';

type PageHeadingProps = Omit<ComponentProps<typeof Heading>, 'level' | 'id'>;

/**
 * The page's level-1 heading. It can take focus (but isn't in the tab order), so the skip link
 * targets it and in-app navigation moves focus to it, which makes screen readers announce the
 * new page. Every page renders exactly one.
 */
export function PageHeading(props: PageHeadingProps) {
  // S2's Heading passes extra attributes on to its <h1>, but its props type omits tabIndex.
  const focusable = {tabIndex: -1};
  return <Heading {...props} {...focusable} level={1} id={PAGE_HEADING_ID} />;
}
