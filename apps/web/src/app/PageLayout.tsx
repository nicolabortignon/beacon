/**
 * A page inside the app frame, and its columns (Hadar, docs/plans/2027-01-02-hadar-full-width.md).
 * The page takes the whole width beside the navigation; what holds its content to a readable width
 * is one of a few structures, chosen by the page: the whole width (`'full'`), one reading column
 * (`'reading'`, 640px), one form column (`'form'`, 560px), or a main column with a side column from
 * 1280px (`aside`). Page widths are written only here (and the measure in `ui/layout.ts`).
 *
 * - S2 gap: S2 1.9.0 has no page layout, column or app-frame component. `Provider` is a surface,
 *   not a layout; `SideNav` is navigation only. Spectrum publishes no column grid: its grid pages
 *   were placeholders (playbook §2.3). So Beacon composes one from the style macro.
 * - Composes: CSS flex and grid from the style macro around the page's S2 components; Beacon's
 *   `PageHeading` and `DocumentTitle`.
 * - Tokens: S2 spacing (page padding 16, then 32 from `md`; gaps 24 between blocks and 32 between
 *   side-by-side columns, the top of Spectrum's region spacing), S2 breakpoints (`md`, and `xl` for
 *   the side column, `SIDE_COLUMN` in `frame.ts`), `heading-xl` for the page's heading, `title-lg`
 *   for a section's, `body` for descriptions at the readable measure (`measure()`).
 * - Widths: the reading column 640 (today's post width: 608px of post text, about 68ch), the form
 *   560, and the side column at least 320 (an S2 `Card` at size L; the chat list pane matches it).
 *   From `xl` the main column takes up to 640 and the side column the rest, at least 320: at 1280
 *   that's 608 and 320, at 1440 640 and 448. The side column's panels flow into as many columns of
 *   at least 320 as fit, so at 1920 there are two.
 * - Behaviour: no keyboard model of its own. The side column is a `section` named by `asideLabel`
 *   (a region landmark; not an `aside`, which axe flags inside `main`), after the main column in
 *   the DOM, so reading and focus order follow what's on screen. Each page has exactly one
 *   level-1 heading, `PageHeading`, the focus target after navigating.
 * - Exit: an S2 page layout or column grid.
 */
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {ReactNode, RefObject} from 'react';
import {measure} from '../ui/layout' with {type: 'macro'};
import {useMediaQuery} from '../ui/useMediaQuery';
import {DocumentTitle} from './DocumentTitle';
import {SIDE_COLUMN} from './frame';
import {PageHeading} from './PageHeading';

/** How wide a page's content runs: the whole page, a reading column or a form column. */
export type PageWidth = 'full' | 'reading' | 'form';

/** What a page's `data-page-width` reports: its width, or `columns` with a side column. */
export type PageStructure = PageWidth | 'columns';

/** Below `xl`, a side column stacks after the main column, or isn't rendered at all. */
export type NarrowAside = 'stack' | 'hide';

// The page takes the whole width beside the navigation: no cap, so the extra width goes to
// columns, grids and tables rather than sitting unused at the end.
const page = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 24,
  width: 'full',
  padding: {default: 16, md: 32},
  boxSizing: 'border-box'
});

// One column holding the whole page, header included: 640 for reading, 560 for forms.
const column = style<{kind: 'reading' | 'form'}>({
  display: 'flex',
  flexDirection: 'column',
  gap: 24,
  minWidth: 0,
  maxWidth: {kind: {reading: 640, form: 560}}
});

const header = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'end',
  justifyContent: 'space-between',
  gap: 16
});

const heading = style({font: 'heading-xl', color: 'heading', margin: 0});

const description = style({font: 'body', color: 'body', margin: 0, marginTop: 8, ...measure()});

// The main column and the side column: stacked below `xl`, side by side from it. A flex row rather
// than a grid, so both widths are the style macro's own sizes (which follow S2's touch scale):
// the main column starts at 640 and gives way first, the side column starts at 320 and takes
// what's left. At 1280 that's 608 and 320; at 1440, 640 and 448.
const columns = style({
  display: 'flex',
  flexDirection: {default: 'column', xl: 'row'},
  alignItems: {default: 'stretch', xl: 'start'},
  columnGap: 32,
  rowGap: 24
});

const mainColumn = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 24,
  minWidth: 0,
  maxWidth: 640,
  flexGrow: 0,
  flexShrink: 1,
  flexBasis: {default: 'auto', xl: 640}
});

// Stacked, it keeps the main column's 640, so the two line up. Its panels flow into as many
// columns of at least 320 as fit (`auto-fit`, so a single panel spans it): one up to 663px, two
// from 664.
const sideColumn = style({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 20rem), 1fr))',
  gap: 24,
  alignItems: 'start',
  minWidth: {default: 0, xl: 320},
  maxWidth: {default: 640, xl: 'none'},
  flexGrow: {default: 0, xl: 1},
  flexShrink: 0,
  flexBasis: {default: 'auto', xl: 320}
});

interface PageColumnsProps {
  /** The side column's panels; `null` while there's nothing to show there. */
  aside: ReactNode;
  /**
   * The side column's name, which makes it a region landmark ("Reporting line"). `null` only for
   * a skeleton's placeholders: the column is then no landmark and is hidden from screen readers.
   */
  asideLabel: string | null;
  /**
   * Below `xl` (1280px): `'stack'` (default) puts the side column after the main column, for
   * content that's nowhere else; `'hide'` doesn't render it (its queries don't run), for content
   * reachable elsewhere on narrower screens.
   */
  narrowAside?: NarrowAside;
  /** The main column. */
  children?: ReactNode;
}

/** Whether `node` renders anything: not `null`, `undefined` or a boolean (`cond && <Panel />`). */
function hasContent(node: ReactNode): boolean {
  return node !== null && node !== undefined && typeof node !== 'boolean';
}

/**
 * A main (reading) column of up to 640px and, from `xl` (1280px), a side column beside it taking
 * the rest. While `aside` is empty (its data still loading), the main column keeps its width and
 * nothing renders beside it. `PageLayout` uses it for `aside`; tab panels use it on their own (a
 * group's Posts tab).
 */
export function PageColumns({
  aside,
  asideLabel,
  narrowAside = 'stack',
  children
}: PageColumnsProps) {
  const isSideColumn = useMediaQuery(SIDE_COLUMN, false);
  const showsAside = hasContent(aside) && (narrowAside === 'stack' || isSideColumn);
  const isPlaceholder = asideLabel === null;
  return (
    <div className={columns}>
      <div className={mainColumn}>{children}</div>
      {showsAside && (
        <section
          className={sideColumn}
          aria-label={asideLabel ?? undefined}
          aria-hidden={isPlaceholder || undefined}>
          {aside}
        </section>
      )}
    </div>
  );
}

interface PageLayoutBaseProps {
  /** Page name for the document title. */
  title: string;
  /** The level-1 heading; defaults to the title. */
  heading?: ReactNode;
  /** A sentence under the heading, at the readable measure. */
  description?: ReactNode;
  /** Buttons beside the heading. */
  actions?: ReactNode;
  /**
   * How wide the content runs: `'full'` (default), the page's whole width; `'reading'`, one 640px
   * column (release notes); `'form'`, one 560px column (settings). The heading, description and
   * actions are as wide as the content. Ignored with `aside`.
   */
  width?: PageWidth;
  /** Above the heading: a `nav` of S2 `Breadcrumbs` (a moderation case's "Reports › …"). */
  breadcrumbs?: ReactNode;
  /**
   * In place of the heading block (heading, description and actions), for pages with a header of
   * their own (a group's, a profile's). It must render `PageHeading`, the page's one h1.
   */
  header?: ReactNode;
  /** @deprecated until Hadar's closing task: means `width="reading"`. */
  isNarrow?: boolean;
  children?: ReactNode;
}

/** No side column: the content runs at `width`. */
interface WithoutAside {
  aside?: undefined;
  asideLabel?: undefined;
  narrowAside?: undefined;
}

/**
 * A side column from `xl` (1280px): the children become the main (reading) column, up to 640px,
 * and the heading block spans the page. See `PageColumns`. Pass `aside` in every state of the page,
 * `null` while it loads: the layout (and the heading element, which may have focus) then stays put
 * when it arrives.
 */
interface WithAside {
  aside: ReactNode;
  asideLabel: string | null;
  narrowAside?: NarrowAside;
}

export type PageLayoutProps = PageLayoutBaseProps & (WithoutAside | WithAside);

/**
 * A page inside the app frame: its heading (the focus target after navigating) and content, at
 * the width the page picks, or in columns with `aside`. It reports its structure in
 * `data-page-width` (`full`, `reading`, `form` or `columns`), for tests and for reading
 * screenshots.
 */
export function PageLayout({
  title,
  heading: headingText,
  description: text,
  actions,
  width,
  breadcrumbs,
  header: customHeader,
  isNarrow,
  aside,
  asideLabel,
  narrowAside,
  children
}: PageLayoutProps) {
  // Columns as soon as `aside` is passed, even while it's `null`.
  const hasAside = aside !== undefined;
  const contentWidth: PageWidth = width ?? (isNarrow ? 'reading' : 'full');
  const structure: PageStructure = hasAside ? 'columns' : contentWidth;
  const head = (
    <>
      {breadcrumbs}
      {customHeader ?? (
        <div className={header}>
          <div>
            <PageHeading styles={heading}>{headingText ?? title}</PageHeading>
            {text && <p className={description}>{text}</p>}
          </div>
          {actions}
        </div>
      )}
    </>
  );
  return (
    <div className={page} data-page-width={structure}>
      <DocumentTitle page={title} />
      {structure === 'reading' || structure === 'form' ? (
        <div className={column({kind: structure})}>
          {head}
          {children}
        </div>
      ) : (
        <>
          {head}
          {hasAside ? (
            <PageColumns
              aside={aside}
              asideLabel={asideLabel ?? null}
              narrowAside={narrowAside}>
              {children}
            </PageColumns>
          ) : (
            children
          )}
        </>
      )}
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
