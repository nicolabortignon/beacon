// The style macro's `style()`, called as a plain function, names the classes a macro call makes.
import {style} from '@react-spectrum/s2/style';
import {screen, waitFor} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {sessionQueryKey} from '../lib/session';
import {member, owner} from '../test/fixtures';
import {renderComponent} from '../test/renderComponent';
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

  it('keeps a place for Edit profile on the reader’s own, and none for Saved posts (in the account menu)', async () => {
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
});
