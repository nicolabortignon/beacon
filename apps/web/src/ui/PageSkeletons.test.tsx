// The style macro's `style()`, called as a plain function, names the classes a macro call makes.
import {style} from '@react-spectrum/s2/style';
import {screen, waitFor} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {sessionQueryKey} from '../lib/session';
import {member, owner} from '../test/fixtures';
import {renderComponent} from '../test/renderComponent';
import {setScreenWidth} from '../test/screenWidth';
import {
  GroupPageSkeleton,
  PostPageSkeleton,
  PostPlaceholders,
  ProfilePageSkeleton
} from './PageSkeletons';

// The classes a style sets, without the marker each style() call adds for itself.
function classesOf(styles: string): string[] {
  return styles.split(' ').filter(name => name !== '' && !name.startsWith('-macro-static-'));
}

/** The places kept for buttons, in the order they come, by kind: `button`, `action` or `icon`. */
function buttonPlaces(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>('[data-placeholder]')].map(
    place => place.dataset.placeholder ?? ''
  );
}

/** The button place holding the placeholder `label`, which is for the eye only. */
function buttonPlace(label: string): HTMLElement | null {
  const text = screen.getByText(label);
  expect(text.closest('[aria-hidden="true"]')).not.toBeNull();
  expect(text.closest('[inert]')).not.toBeNull();
  return text.closest<HTMLElement>('[data-placeholder]');
}

/** Nothing in a skeleton can be reached or pressed: screen readers get its status line alone. */
function expectNothingToPress() {
  expect(screen.queryAllByRole('button')).toHaveLength(0);
  expect(screen.queryAllByRole('link')).toHaveLength(0);
}

/** What the skeleton's page reports in `data-page-width`, as its real page will. */
function pageWidth(container: HTMLElement): string | undefined {
  return container.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth;
}

/**
 * The skeleton's side column: there, hidden from screen readers and no landmark (its panels are
 * placeholders), with its panels one above the other as on the real page, or null when it isn't
 * rendered.
 */
function sideColumn(): HTMLElement | null {
  const column = document.querySelector<HTMLElement>('section');
  if (column) {
    expect(column.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('region')).toBeNull();
    const oneAboveTheOther = classesOf(style({display: 'flex', flexDirection: 'column'}));
    expect(column.className.split(' ')).toEqual(expect.arrayContaining(oneAboveTheOther));
  }
  return column;
}

/**
 * Whether `text` sits in the main column beside a side column: at most 800px, at the start, as on
 * the real page, where it lines up with the page's header.
 */
function inMainColumn(text: string): boolean {
  const reading = new Set(classesOf(style({maxWidth: 800, marginX: 0})));
  let element: HTMLElement | null = screen.getAllByText(text)[0] ?? null;
  while (element && !element.dataset.pageWidth) {
    if ([...reading].every(name => element!.classList.contains(name))) return true;
    element = element.parentElement;
  }
  return false;
}

describe('PostPlaceholders', () => {
  it('keeps places for the post’s menu, Like, the reaction picker and Comment', () => {
    const {container} = renderComponent(<PostPlaceholders />);

    // The menu is an icon button at the end of the header; the picker is one beside Like.
    expect(buttonPlaces(container)).toEqual(['icon', 'action', 'icon', 'action']);
    expect(buttonPlace('Like')?.dataset.placeholder).toBe('action');
    expect(buttonPlace('Comment')?.dataset.placeholder).toBe('action');
    expectNothingToPress();
  });

  it('sizes them as S2’s quiet action buttons at size M: 32px high, 40px on touch screens', () => {
    renderComponent(<PostPlaceholders />);

    const quiet = classesOf(style({height: 32, minWidth: 32, paddingX: 'edge-to-text'}));
    expect(buttonPlace('Like')?.className.split(' ')).toEqual(expect.arrayContaining(quiet));
  });
});

describe('PostPageSkeleton', () => {
  it('has the post page’s columns: the post alone at 1024px, a panel beside it at 1280px', () => {
    const display = setScreenWidth(1024);
    const {container} = renderComponent(<PostPageSkeleton />);

    expect(pageWidth(container)).toBe('columns');
    expect(inMainColumn('Like')).toBe(true);
    expect(sideColumn()).toBeNull();

    display.resize(1280);
    expect(sideColumn()?.children).toHaveLength(1);
    expectNothingToPress();
  });

  it('keeps a place for “More from” the post’s group, a button under the post', () => {
    const {container} = renderComponent(<PostPageSkeleton />);

    const place = buttonPlace('More from the group');
    expect(buttonPlaces(container).at(-1)).toBe('button');
    expect(place?.dataset.placeholder).toBe('button');
    // S2's Button at size M: 32px high (40px on touch screens), with pill padding.
    const button = classesOf(style({height: 32, minWidth: 32, paddingX: 'pill'}));
    expect(place?.className.split(' ')).toEqual(expect.arrayContaining(button));
    expectNothingToPress();
  });

  it('moves the way to the group into the panel beside the post at 1280px', () => {
    setScreenWidth(1280);
    renderComponent(<PostPageSkeleton />);

    expect(screen.queryByText('More from the group')).toBeNull();
    const side = sideColumn();
    expect(side?.textContent).toContain('Who can post');
    expect(side?.contains(buttonPlace('Go to the group'))).toBe(true);
    expectNothingToPress();
  });
});

describe('ProfilePageSkeleton', () => {
  it('keeps a place for Message on someone else’s profile', async () => {
    const {queryClient} = renderComponent(<ProfilePageSkeleton personId={member.id} />, {
      user: owner
    });

    // Once it knows who's reading.
    await waitFor(() => expect(queryClient.getQueryData(sessionQueryKey)).toBeDefined());
    expect(buttonPlace('Message')?.dataset.placeholder).toBe('button');
    expect(screen.queryByText('Edit profile')).toBeNull();
    expectNothingToPress();
  });

  it('keeps a place for Edit profile on the reader’s own, not for Saved posts', async () => {
    const {container} = renderComponent(<ProfilePageSkeleton personId={owner.id} />, {
      user: owner
    });

    await screen.findByText('Edit profile');
    expect(buttonPlaces(container)).toEqual(['button']);
    expect(buttonPlace('Edit profile')).not.toBeNull();
    expect(screen.queryByText('Saved posts')).toBeNull();
    expect(screen.queryByText('Message')).toBeNull();
    expectNothingToPress();
  });

  it('stacks the reporting line after the details at 1024px, and beside them at 1280px', () => {
    const display = setScreenWidth(1024);
    const {container} = renderComponent(<ProfilePageSkeleton personId={member.id} />);

    expect(pageWidth(container)).toBe('columns');
    expect(inMainColumn('Contact and details')).toBe(true);
    const stacked = sideColumn();
    expect(stacked?.textContent).toContain('Reporting line');
    const details = screen.getByText('Contact and details');
    const order = details.compareDocumentPosition(stacked!);
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    display.resize(1280);
    expect(sideColumn()).toBe(stacked);
  });
});

describe('GroupPageSkeleton', () => {
  it('keeps places only for the buttons every reader has: its posts’, not the header’s', () => {
    const {container} = renderComponent(<GroupPageSkeleton />);

    // Join, Ask to join and the group's menu depend on who's reading, which only the group says.
    expect(buttonPlaces(container)).toEqual([
      ...['icon', 'action', 'icon', 'action'],
      ...['icon', 'action', 'icon', 'action']
    ]);
    expect(screen.getAllByText('Like')).toHaveLength(2);
    expectNothingToPress();
  });

  it('spans the page, with the posts alone at 1024px and two panels beside them at 1280px', () => {
    const display = setScreenWidth(1024);
    const {container} = renderComponent(<GroupPageSkeleton />);

    expect(pageWidth(container)).toBe('full');
    expect(inMainColumn('Like')).toBe(true);
    expect(inMainColumn('Posts')).toBe(false);
    expect(sideColumn()).toBeNull();

    display.resize(1280);
    const side = sideColumn();
    expect(side?.children).toHaveLength(2);
    // As GroupAside: what it's about, then who's in it, each with the way to its tab.
    expect(side?.children[0]?.textContent).toContain('More about this group');
    expect(side?.children[1]?.textContent).toContain('See all 24 members');
    expectNothingToPress();
  });
});
