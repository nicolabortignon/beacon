// The style macro's `style()`, called as a plain function, names the classes a macro call makes.
import {style} from '@react-spectrum/s2/style';
import {screen} from '@testing-library/react';
import {useEffect} from 'react';
import {describe, expect, it} from 'vitest';
import {renderComponent} from '../test/renderComponent';
import {setScreenWidth} from '../test/screenWidth';
import {PageColumns, PageLayout, PageSection} from './PageLayout';

// The classes a style sets, without the marker each style() call adds for itself.
function classesOf(styles: string): string[] {
  return styles.split(' ').filter(name => name !== '' && !name.startsWith('-macro-static-'));
}

/** Whether `element` has every class `styles` sets. */
function hasStyle(element: Element | null, styles: string): boolean {
  const own = new Set(element?.className.split(' '));
  return classesOf(styles).every(name => own.has(name));
}

// The reading column: up to 800px, centred in the page (feeds, release notes). The main column
// beside a side column: up to 800px too, but at the start, lined up with the page's header, which
// spans both columns; what's left over sits between it and the side column, which ends where the
// header ends. The form column: up to 560px, at the page's start.
const READING = style({maxWidth: 800});
const CENTRED = style({marginX: 'auto'});
const AT_THE_START = style({marginX: 0});
const SPREAD = style({justifyContent: {xl: 'space-between'}});
const FORM = style({maxWidth: 560});
const MEASURE = style({maxWidth: '[72ch]'});

// A side column is one column of panels, one above the other, at every width: never a grid of
// them. From `xl` it takes a quarter of the width, at least 320px; stacked below, it lines up with
// the main column, up to 800px at the start.
const ONE_ABOVE_THE_OTHER = style({display: 'flex', flexDirection: 'column'});
const GRID = style({display: 'grid'});
const A_QUARTER = style({flexBasis: {default: 'auto', xl: '25%'}, minWidth: {default: 0, xl: 320}});
const LINED_UP = style({maxWidth: {default: 800, xl: 'none'}, marginX: 0});
// Side by side, the main column gives way first: it alone shrinks (down to nothing, its content
// permitting), and neither grows, so the spare width stays empty between them.
const GIVES_WAY = style({flexGrow: 0, flexShrink: 1, minWidth: 0});
const HOLDS_ITS_WIDTH = style({flexGrow: 0, flexShrink: 0});

/** The element `data-page-width` is on: the page. */
function thePage(): HTMLElement {
  const page = document.querySelector<HTMLElement>('[data-page-width]');
  expect(page).not.toBeNull();
  return page!;
}

/** Whether `first` comes before `second` in the document, as reading and focus order go. */
function comesBefore(first: Node, second: Node): boolean {
  return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
}

/** A side panel that counts how often it's mounted, as one running its own queries would. */
function countingPanel() {
  const count = {mounts: 0};
  function Panel() {
    useEffect(() => {
      count.mounts += 1;
    }, []);
    return <p>Your groups</p>;
  }
  return {count, Panel};
}

describe('PageLayout widths', () => {
  it('runs the whole width by default, the heading block spanning the page', () => {
    renderComponent(
      <PageLayout title="Notifications">
        <p>Body</p>
      </PageLayout>
    );

    const page = thePage();
    expect(page.dataset.pageWidth).toBe('full');
    expect(screen.getByText('Body').parentElement).toBe(page);
    expect(hasStyle(page, READING)).toBe(false);
    expect(hasStyle(page, CENTRED)).toBe(false);
    const heading = screen.getByRole('heading', {level: 1, name: 'Notifications'});
    expect(page.contains(heading)).toBe(true);
  });

  it.each([
    ['reading', READING, true],
    ['form', FORM, false]
  ] as const)(
    'holds a %s page, heading and all, in one column as wide as the body',
    (width, columnStyle, isCentred) => {
      renderComponent(
        <PageLayout
          title="Settings"
          description="How Beacon looks."
          actions={<button>Save</button>}
          width={width}>
          <p>Body</p>
        </PageLayout>
      );

      const page = thePage();
      expect(page.dataset.pageWidth).toBe(width);
      const column = screen.getByText('Body').parentElement!;
      expect(column).not.toBe(page);
      expect(hasStyle(column, columnStyle)).toBe(true);
      // The reading column sits in the middle, the rest of the width left empty; a form at the start.
      expect(hasStyle(column, CENTRED)).toBe(isCentred);
      for (const part of [
        screen.getByRole('heading', {level: 1, name: 'Settings'}),
        screen.getByText('How Beacon looks.'),
        screen.getByRole('button', {name: 'Save'})
      ]) {
        expect(column.contains(part)).toBe(true);
      }
    }
  );

  it('sets the description at the readable measure', () => {
    renderComponent(<PageLayout title="Groups" description="Groups you belong to." />);

    expect(hasStyle(screen.getByText('Groups you belong to.'), MEASURE)).toBe(true);
  });
});

describe('PageLayout headings', () => {
  it('has exactly one level-1 heading, the title unless a heading is given', () => {
    renderComponent(
      <PageLayout title="Post by Maya" heading="Maya’s post">
        <PageSection heading="Comments" />
      </PageLayout>
    );

    const headings = screen.getAllByRole('heading', {level: 1});
    expect(headings.map(heading => heading.textContent)).toEqual(['Maya’s post']);
  });

  it('puts breadcrumbs before the heading', () => {
    renderComponent(
      <PageLayout
        title="Report about a post"
        breadcrumbs={
          <nav aria-label="Breadcrumbs">
            <a href="/moderation">Reports</a>
          </nav>
        }
      />
    );

    const breadcrumbs = screen.getByRole('navigation', {name: 'Breadcrumbs'});
    const heading = screen.getByRole('heading', {level: 1, name: 'Report about a post'});
    expect(comesBefore(breadcrumbs, heading)).toBe(true);
  });

  it('lets a page bring its own header in place of the heading block', () => {
    renderComponent(
      <PageLayout
        title="Design"
        heading="Not shown"
        description="Not shown either"
        header={<header data-testid="group-header">Design team</header>}>
        <p>Body</p>
      </PageLayout>
    );

    expect(screen.getByTestId('group-header').parentElement).toBe(thePage());
    expect(screen.queryByText('Not shown')).toBeNull();
    expect(screen.queryByText('Not shown either')).toBeNull();
    expect(screen.queryByRole('heading', {level: 1})).toBeNull();
  });
});

describe('PageLayout with a side column', () => {
  it('puts a named region after the main column from 1280px, the heading spanning both', () => {
    setScreenWidth(1280);
    renderComponent(
      <PageLayout
        title="Home"
        width="form"
        aside={<p>Your groups</p>}
        asideLabel="Side panels"
        narrowAside="hide">
        <p>Feed</p>
      </PageLayout>
    );

    const page = thePage();
    // The side column overrides the width.
    expect(page.dataset.pageWidth).toBe('columns');
    const region = screen.getByRole('region', {name: 'Side panels'});
    const main = screen.getByText('Feed').parentElement!;
    // The main column is a feed's width, up to 800, but at the start rather than centred.
    expect(hasStyle(main, READING)).toBe(true);
    expect(hasStyle(main, CENTRED)).toBe(false);
    expect(hasStyle(main, AT_THE_START)).toBe(true);
    expect(main.contains(region)).toBe(false);
    expect(comesBefore(main, region)).toBe(true);
    expect(region.contains(screen.getByText('Your groups'))).toBe(true);
    // The heading block sits above both columns, at the page's width: the columns are the page's
    // too, so the main column starts where the heading does, and the side column, the last in a
    // row whose spare width goes between the two, ends where the heading block ends.
    const heading = screen.getByRole('heading', {level: 1, name: 'Home'});
    const columns = main.parentElement!;
    expect(columns.contains(heading)).toBe(false);
    expect(page.contains(heading)).toBe(true);
    expect(columns.parentElement).toBe(page);
    expect(hasStyle(columns, SPREAD)).toBe(true);
  });

  it('keeps the side column’s panels one above the other, a quarter of the width from 1280px', () => {
    setScreenWidth(1920);
    renderComponent(
      <PageLayout
        title="Design"
        aside={
          <>
            <section aria-label="About">About</section>
            <section aria-label="Members">Members</section>
          </>
        }
        asideLabel="About Design"
        narrowAside="hide">
        <p>Posts</p>
      </PageLayout>
    );

    const region = screen.getByRole('region', {name: 'About Design'});
    // Never two columns of panels, however wide: About above Members.
    expect(hasStyle(region, ONE_ABOVE_THE_OTHER)).toBe(true);
    expect(hasStyle(region, GRID)).toBe(false);
    expect(
      [...region.children].map(panel => panel.getAttribute('aria-label'))
    ).toEqual(['About', 'Members']);
    // A quarter of the page's width, at least 320px: a smaller share than the posts'.
    expect(hasStyle(region, A_QUARTER)).toBe(true);
  });

  it('lets the main column give way first: the side column neither shrinks nor grows', () => {
    setScreenWidth(1280);
    renderComponent(
      <PageLayout title="Design" aside={<p>About</p>} asideLabel="About Design" narrowAside="hide">
        <p>Posts</p>
      </PageLayout>
    );

    // At 1280 that leaves the posts 608 beside 320; from 1472 they have their 800.
    expect(hasStyle(screen.getByText('Posts').parentElement, GIVES_WAY)).toBe(true);
    const region = screen.getByRole('region', {name: 'About Design'});
    expect(hasStyle(region, HOLDS_ITS_WIDTH)).toBe(true);
    expect(hasStyle(region, A_QUARTER)).toBe(true);
  });

  it('doesn’t mount a hidden side column below 1280px, and mounts it from there', () => {
    const display = setScreenWidth(1024);
    const {count, Panel} = countingPanel();
    renderComponent(
      <PageLayout title="Home" aside={<Panel />} asideLabel="Your groups" narrowAside="hide">
        <p>Feed</p>
      </PageLayout>
    );

    expect(thePage().dataset.pageWidth).toBe('columns');
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.queryByText('Your groups')).toBeNull();
    expect(count.mounts).toBe(0);

    display.resize(1280);
    expect(screen.getByRole('region', {name: 'Your groups'})).toBeDefined();
    expect(count.mounts).toBe(1);
  });

  it('has no side column where the screen’s width is unknown, with hide', () => {
    // jsdom has no matchMedia unless a test sets a width: pages' tests see no side columns.
    const {count, Panel} = countingPanel();
    renderComponent(
      <PageLayout title="Home" aside={<Panel />} asideLabel="Your groups" narrowAside="hide" />
    );

    expect(screen.queryByRole('region')).toBeNull();
    expect(count.mounts).toBe(0);
  });

  it('stacks the side column after the main column below 1280px, by default', () => {
    setScreenWidth(1024);
    renderComponent(
      <PageLayout title="Maya Lindqvist" aside={<p>Her manager</p>} asideLabel="Reporting line">
        <p>Contact and details</p>
      </PageLayout>
    );

    const region = screen.getByRole('region', {name: 'Reporting line'});
    const main = screen.getByText('Contact and details').parentElement!;
    expect(comesBefore(main, region)).toBe(true);
    // Stacked, it keeps the main column's width and place (up to 800, at the start, under the
    // header's start), so the two line up, and its panels stay one above the other.
    expect(hasStyle(main, READING)).toBe(true);
    expect(hasStyle(main, AT_THE_START)).toBe(true);
    expect(hasStyle(region, LINED_UP)).toBe(true);
    expect(hasStyle(region, CENTRED)).toBe(false);
    expect(hasStyle(region, ONE_ABOVE_THE_OTHER)).toBe(true);
    expect(hasStyle(region, GRID)).toBe(false);
  });

  it('keeps the columns while the side column’s content loads, with nothing beside them', () => {
    setScreenWidth(1280);
    renderComponent(
      <PageLayout title="Post" aside={null} asideLabel="About the group" narrowAside="hide">
        <p>The post</p>
      </PageLayout>
    );

    expect(thePage().dataset.pageWidth).toBe('columns');
    const main = screen.getByText('The post').parentElement!;
    expect(hasStyle(main, READING)).toBe(true);
    expect(document.querySelector('section')).toBeNull();
    expect(screen.queryByRole('region')).toBeNull();
    // The side column's place is kept, empty and hidden, so the main column keeps its width when
    // it arrives.
    const place = main.nextElementSibling;
    expect(place?.getAttribute('aria-hidden')).toBe('true');
    expect(place?.textContent).toBe('');
    expect(hasStyle(place, A_QUARTER)).toBe(true);
  });

  it('keeps no place for a loading side column below 1280px', () => {
    setScreenWidth(1024);
    renderComponent(
      <PageLayout title="Post" aside={null} asideLabel="About the group">
        <p>The post</p>
      </PageLayout>
    );

    expect(screen.getByText('The post').parentElement!.nextElementSibling).toBeNull();
  });

  it('hides a skeleton’s placeholder column from screen readers, and makes it no landmark', () => {
    setScreenWidth(1280);
    renderComponent(
      <PageLayout title="Post" aside={<p>Placeholder</p>} asideLabel={null} narrowAside="hide" />
    );

    const column = screen.getByText('Placeholder').closest('section');
    expect(column).not.toBeNull();
    expect(column!.getAttribute('aria-hidden')).toBe('true');
    expect(column!.hasAttribute('aria-label')).toBe(false);
    expect(screen.queryByRole('region')).toBeNull();
  });
});

describe('PageColumns', () => {
  it('lays out a tab panel’s own columns, with its side column a named region', () => {
    setScreenWidth(1280);
    renderComponent(
      <PageColumns aside={<p>About</p>} asideLabel="About Design team" narrowAside="hide">
        <p>Posts</p>
      </PageColumns>
    );

    const region = screen.getByRole('region', {name: 'About Design team'});
    const main = screen.getByText('Posts').parentElement!;
    expect(comesBefore(main, region)).toBe(true);
    // Lined up with what's above the panel (a group's header and tabs, which also head its
    // full-width About and Members tabs): the posts at its start, the side column at its end.
    expect(hasStyle(main, READING)).toBe(true);
    expect(hasStyle(main, CENTRED)).toBe(false);
    expect(hasStyle(main, AT_THE_START)).toBe(true);
    expect(hasStyle(main.parentElement, SPREAD)).toBe(true);
    expect(hasStyle(region, ONE_ABOVE_THE_OTHER)).toBe(true);
  });
});
