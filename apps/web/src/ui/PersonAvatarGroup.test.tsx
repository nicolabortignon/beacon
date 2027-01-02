// The style macro, called as a plain function, names the classes a macro call would make.
import {style} from '@react-spectrum/s2/style';
import {render, screen} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {personPhoto} from '../test/mockApi';
import {PersonAvatarGroup, avatarGroupContents, avatarGroupLabel} from './PersonAvatarGroup';

// The classes a style sets, without the marker each style() call adds for itself.
function classesOf(styles: string): string[] {
  return styles.split(' ').filter(name => name !== '' && !name.startsWith('-macro-static-'));
}

const people = [
  {id: 'priya', name: 'Priya Raman', photo: personPhoto(1)},
  {id: 'theo', name: 'Theo Mensah', photo: null},
  {id: 'ada', name: 'Ada Lovelace', photo: personPhoto(3)}
];

describe('avatarGroupContents', () => {
  it('shows the first `max`, at least one, and counts the rest from the total', () => {
    expect(avatarGroupContents(people, 2)).toEqual({visible: people.slice(0, 2), overflow: 1});
    expect(avatarGroupContents(people, 2, 19)).toEqual({visible: people.slice(0, 2), overflow: 17});
    expect(avatarGroupContents(people, 0).visible).toEqual(people.slice(0, 1));
    // A total below the people listed counts them instead.
    expect(avatarGroupContents(people, undefined, 1)).toEqual({visible: people, overflow: 0});
    expect(avatarGroupContents([], 2, 5)).toEqual({visible: [], overflow: 0});
  });
});

describe('avatarGroupLabel', () => {
  it('names who shows, and how many others there are', () => {
    expect(avatarGroupLabel(['Priya Raman'], 0)).toBe('Priya Raman');
    expect(avatarGroupLabel(['Priya Raman', 'Theo Mensah'], 0)).toBe('Priya Raman and Theo Mensah');
    expect(avatarGroupLabel(['Priya Raman', 'Theo Mensah'], 1)).toBe(
      'Priya Raman, Theo Mensah and 1 other'
    );
    expect(avatarGroupLabel(['Priya Raman', 'Theo Mensah'], 17)).toBe(
      'Priya Raman, Theo Mensah and 17 others'
    );
  });
});

describe('PersonAvatarGroup', () => {
  it('is an S2 avatar group of photos and initials, with "+N" under it, all decorative', () => {
    const warn = vi.spyOn(console, 'warn');
    const {container} = render(<PersonAvatarGroup people={people} max={2} total={19} />);

    const group = container.querySelector('[role="group"]');
    expect(group?.getAttribute('aria-label')).toBe('Priya Raman, Theo Mensah and 17 others');
    // Priya's photo (over her initial while it loads), then Theo's initial.
    const shown = Array.from(group?.children ?? []).map(
      person => person.querySelector('img')?.getAttribute('src') ?? person.textContent
    );
    expect(shown).toEqual([personPhoto(1).thumb, 'T']);
    expect(screen.getByText('+17').parentElement?.getAttribute('aria-hidden')).toBe('true');
    // S2 asks for a name for every group; it has one.
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps "+N" under the faces by default, in a slot as wide as they are', () => {
    render(<PersonAvatarGroup people={people} max={2} total={19} />);

    const group = screen.getByText('+17').parentElement!;
    expect(group.className.split(' ')).toEqual(
      expect.arrayContaining(classesOf(style({flexDirection: 'column'})))
    );
  });

  it('puts "+N" after the faces, on the same line, where there’s room beside them', () => {
    render(<PersonAvatarGroup people={people} max={2} total={32} countPlacement="after" />);

    // A group's Members panel: "+30" went under the faces, though the panel had room beside them.
    const group = screen.getByText('+30').parentElement!;
    expect(group.getAttribute('aria-hidden')).toBe('true');
    expect(group.className.split(' ')).toEqual(
      expect.arrayContaining(classesOf(style({flexDirection: 'row', flexWrap: 'nowrap'})))
    );
    expect(group.lastElementChild?.textContent).toBe('+30');
  });

  it('draws nothing for nobody, and no "+N" when everyone shows', () => {
    expect(render(<PersonAvatarGroup people={[]} />).container.innerHTML).toBe('');
    render(<PersonAvatarGroup people={people.slice(0, 2)} max={2} />);
    expect(screen.queryByText(/^\+\d+$/)).toBeNull();
  });
});
