import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {ReactNode, RefObject} from 'react';
import {DocumentTitle} from './DocumentTitle';
import {PageHeading} from './PageHeading';

const page = style<{isNarrow?: boolean}>({
  display: 'flex',
  flexDirection: 'column',
  gap: 24,
  width: 'full',
  // Feeds read best in a narrower column.
  maxWidth: {default: 960, isNarrow: 720},
  padding: {default: 16, md: 32},
  boxSizing: 'border-box'
});

const header = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'end',
  justifyContent: 'space-between',
  gap: 16
});

const heading = style({font: 'heading-xl', color: 'heading', margin: 0});

const description = style({font: 'body', color: 'body', margin: 0, marginTop: 8, maxWidth: 640});

interface PageLayoutProps {
  /** Page name for the document title. */
  title: string;
  /** The level-1 heading; defaults to the title. */
  heading?: ReactNode;
  description?: ReactNode;
  /** Buttons beside the heading. */
  actions?: ReactNode;
  /** A narrower column, for feeds. */
  isNarrow?: boolean;
  children?: ReactNode;
}

/** A page inside the app frame: its heading (the focus target after navigating) and content. */
export function PageLayout({
  title,
  heading: headingText,
  description: text,
  actions,
  isNarrow,
  children
}: PageLayoutProps) {
  return (
    <div className={page({isNarrow})}>
      <DocumentTitle page={title} />
      <div className={header}>
        <div>
          <PageHeading styles={heading}>{headingText ?? title}</PageHeading>
          {text && <p className={description}>{text}</p>}
        </div>
        {actions}
      </div>
      {children}
    </div>
  );
}

/**
 * A titled part of a page, with a level-2 heading. With `headingRef`, the heading can take focus
 * (outside the tab order), e.g. when the item that had focus is removed from the section.
 */
export function PageSection({
  heading: headingText,
  description: text,
  headingRef,
  children
}: {
  heading: string;
  description?: ReactNode;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  children?: ReactNode;
}) {
  return (
    <section className={style({display: 'flex', flexDirection: 'column', gap: 16})}>
      <div>
        <h2
          ref={headingRef}
          tabIndex={headingRef ? -1 : undefined}
          className={style({font: 'title-lg', color: 'heading', margin: 0})}>
          {headingText}
        </h2>
        {text && <p className={description}>{text}</p>}
      </div>
      {children}
    </section>
  );
}
