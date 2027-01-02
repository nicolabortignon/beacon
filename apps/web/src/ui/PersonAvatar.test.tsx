import type {PersonPhoto} from '@beacon/core';
import {AvatarContext, AvatarGroup, Content, Text, UserCard} from '@react-spectrum/s2';
import {fireEvent, render} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {Initials} from '../app/Initials';
import {PersonAvatar} from './PersonAvatar';

const MAYA = '0190a5d2-0000-7000-8000-000000000001';
const THEO = '0190a5d2-0000-7000-8000-000000000003';

function photoOf(mediaId: string): PersonPhoto {
  return {thumb: `/api/v1/media/${mediaId}/thumb`, large: `/api/v1/media/${mediaId}/large`};
}

const PHOTO = photoOf('0192f1e4-7c3a-7d2e-9b10-3f6e8a1c2d4b');
const NEW_PHOTO = photoOf('0192f1e4-7c3a-7d2e-9b10-3f6e8a1c2d4c');

const image = (container: HTMLElement) => container.querySelector('img');
const initials = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-hue]');
const root = (container: HTMLElement) => container.firstElementChild as HTMLElement;

/** What `Initials` alone draws for these props, to compare markup with. */
function initialsMarkup(...props: Parameters<typeof Initials>) {
  return render(<Initials {...props[0]} />).container.innerHTML;
}

describe('PersonAvatar', () => {
  it('without a photo, draws the initials exactly as Initials does', () => {
    const medium = render(<PersonAvatar name="Maya Lindqvist" id={MAYA} photo={null} />);
    const large = render(<PersonAvatar name="Maya Lindqvist" id={MAYA} photo={null} size="L" />);
    const generic = render(<PersonAvatar name="李小龍" photo={null} />);

    expect(medium.container.innerHTML).toBe(initialsMarkup({name: 'Maya Lindqvist', id: MAYA}));
    expect(large.container.innerHTML).toBe(
      initialsMarkup({name: 'Maya Lindqvist', id: MAYA, size: 'L'})
    );
    expect(generic.container.innerHTML).toBe(initialsMarkup({name: '李小龍'}));
    expect(image(medium.container)).toBeNull();
  });

  it('shows the thumbnail at M and the large square at L, decorative', () => {
    const medium = render(<PersonAvatar name="Maya Lindqvist" id={MAYA} photo={PHOTO} />);
    const large = render(<PersonAvatar name="Maya Lindqvist" id={MAYA} photo={PHOTO} size="L" />);

    expect(image(medium.container)?.getAttribute('src')).toBe(PHOTO.thumb);
    expect(image(large.container)?.getAttribute('src')).toBe(PHOTO.large);
    for (const {container} of [medium, large]) {
      expect(image(container)?.getAttribute('alt')).toBe('');
      expect(root(container).getAttribute('aria-hidden')).toBe('true');
    }
  });

  it('draws the photo at the initials’ size, 32 and 80 pixels', () => {
    const medium = render(<PersonAvatar name="Maya Lindqvist" id={MAYA} photo={PHOTO} />);
    const large = render(<PersonAvatar name="Maya Lindqvist" id={MAYA} photo={PHOTO} size="L" />);

    // S2's Avatar sizes itself inline, in rem.
    expect(image(medium.container)?.parentElement?.style.width).toBe('2rem');
    expect(image(large.container)?.parentElement?.style.width).toBe('5rem');
  });

  it('keeps pace with the initials at the touch scale, where S2 scales them by 1.25', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      media: query,
      matches: query === 'not ((hover: hover) and (pointer: fine))',
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {}
    }));
    const {container} = render(<PersonAvatar name="Maya Lindqvist" id={MAYA} photo={PHOTO} />);

    expect(image(container)?.parentElement?.style.width).toBe('2.5rem');
  });

  it('keeps the initials showing until the photo has loaded, then shows the photo over them', () => {
    const {container} = render(<PersonAvatar name="Maya Lindqvist" id={MAYA} photo={PHOTO} />);

    expect(initials(container)?.textContent).toBe('ML');
    expect(root(container).dataset.photo).toBe('loading');

    fireEvent.load(image(container) as HTMLImageElement);

    expect(root(container).dataset.photo).toBe('shown');
    expect(image(container)).not.toBeNull();
  });

  it('lets the initials show through while S2 fades a slow photo in: no grey circle', () => {
    const {container} = render(<PersonAvatar name="Maya Lindqvist" id={MAYA} photo={PHOTO} />);

    fireEvent.load(image(container) as HTMLImageElement);

    // S2's Image puts a grey background behind a photo it fades in; the initials are underneath.
    expect(image(container)?.parentElement?.style.backgroundColor).toBe('transparent');
  });

  it('falls back to the initials alone when the photo fails, and tries a new photo again', () => {
    const {container, rerender} = render(
      <PersonAvatar name="Maya Lindqvist" id={MAYA} photo={PHOTO} />
    );

    fireEvent.error(image(container) as HTMLImageElement);

    expect(image(container)).toBeNull();
    expect(container.innerHTML).toBe(initialsMarkup({name: 'Maya Lindqvist', id: MAYA}));

    // The same photo again stays as initials; a new photo (a new path) is tried.
    rerender(<PersonAvatar name="Maya Lindqvist" id={MAYA} photo={{...PHOTO}} />);
    expect(image(container)).toBeNull();
    rerender(<PersonAvatar name="Maya Lindqvist" id={MAYA} photo={NEW_PHOTO} />);
    expect(image(container)?.getAttribute('src')).toBe(NEW_PHOTO.thumb);
  });

  it('is the same person in every state: their colour stays under a photo', () => {
    const {container} = render(<PersonAvatar name="Maya Lindqvist" id={MAYA} photo={PHOTO} />);
    const plain = render(<PersonAvatar name="Maya Lindqvist" id={MAYA} photo={null} />);

    expect(initials(container)?.dataset.hue).toBe(initials(plain.container)?.dataset.hue);
  });

  describe('presence (Betelgeuse)', () => {
    const dot = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-presence]');

    it('marks someone active with a dot over their initials or photo, hidden like the avatar', () => {
      const plain = render(<PersonAvatar name="Maya Lindqvist" id={MAYA} photo={null} isActive />);
      const photo = render(<PersonAvatar name="Maya Lindqvist" id={MAYA} photo={PHOTO} isActive />);

      for (const {container} of [plain, photo]) {
        expect(dot(container)).not.toBeNull();
        // Decorative: whoever shows it says "active now" in words (a label or a status light).
        expect(dot(container)?.closest('[aria-hidden="true"]')).toBe(root(container));
      }
      expect(initials(plain.container)?.dataset.hue).toBeDefined();
      expect(image(photo.container)).not.toBeNull();
    });

    it('draws no dot for someone who isn’t active, exactly as before', () => {
      const {container} = render(
        <PersonAvatar name="Maya Lindqvist" id={MAYA} photo={null} isActive={false} />
      );

      expect(dot(container)).toBeNull();
      expect(container.innerHTML).toBe(initialsMarkup({name: 'Maya Lindqvist', id: MAYA}));
    });
  });

  describe('in an S2 UserCard', () => {
    function card(size: 'S' | 'M' | 'L' | 'XL', photo: PersonPhoto | null) {
      return render(
        <UserCard size={size}>
          <PersonAvatar name="Maya Lindqvist" id={MAYA} photo={photo} />
          <Content>
            <Text slot="title">Maya Lindqvist</Text>
          </Content>
        </UserCard>
      );
    }
    const inCard = (container: HTMLElement) =>
      container.querySelector<HTMLElement>('[aria-hidden="true"]');

    it('takes the card’s avatar size for the initials: 48px at S, 64px at M and L, 80px at XL', () => {
      // S2 draws a UserCard's own Avatar at these sizes; the initials stand in for it.
      const expected = {S: 'card-S', M: 'card-M', L: 'card-M', XL: 'L'} as const;
      for (const size of ['S', 'M', 'L', 'XL'] as const) {
        const {container, unmount} = card(size, null);
        expect(inCard(container)?.outerHTML).toBe(
          initialsMarkup({name: 'Maya Lindqvist', id: MAYA, size: expected[size]})
        );
        unmount();
      }
    });

    it('draws the photo at the card’s avatar size too, the thumbnail up to 64px', () => {
      const large = card('L', PHOTO);
      const extraLarge = card('XL', PHOTO);

      expect(image(large.container)?.parentElement?.style.width).toBe('4rem');
      expect(image(large.container)?.getAttribute('src')).toBe(PHOTO.thumb);
      expect(image(extraLarge.container)?.parentElement?.style.width).toBe('5rem');
      expect(image(extraLarge.container)?.getAttribute('src')).toBe(PHOTO.large);
    });

    it('is neither overlapped nor outlined, as people in a group are', () => {
      const inGroup = render(
        <AvatarGroup size={20}>
          <PersonAvatar name="Maya Lindqvist" id={MAYA} photo={PHOTO} />
        </AvatarGroup>
      );
      const alone = render(<PersonAvatar name="Maya Lindqvist" id={MAYA} photo={PHOTO} />);
      const {container} = card('L', PHOTO);

      expect(inCard(container)?.className).toBe(root(alone.container).className);
      expect(inCard(container)?.className).not.toBe(
        inGroup.container.querySelector('[role="group"] > *')?.className
      );
    });
  });

  describe('in an S2 AvatarGroup', () => {
    function group(people: {id: string; name: string; photo: PersonPhoto | null}[]) {
      return render(
        <AvatarGroup size={20}>
          {people.map(person => (
            <PersonAvatar key={person.id} {...person} />
          ))}
        </AvatarGroup>
      );
    }

    it('takes the group’s size: photos at 20px, initials at their small size', () => {
      const {container} = group([
        {id: MAYA, name: 'Maya Lindqvist', photo: PHOTO},
        {id: THEO, name: 'Theo Mensah', photo: null}
      ]);
      const [maya, theo] = Array.from(container.querySelectorAll<HTMLElement>('[role="group"] > *'));

      expect(maya?.querySelector('img')?.parentElement?.style.width).toBe('1.25rem');
      // The small initials show one letter, as InitialsGroup's did.
      expect(theo?.querySelector('[data-hue]')?.textContent).toBe('T');
      expect(theo?.querySelector('[data-hue]')?.className).toBe(
        initials(render(<Initials name="Theo Mensah" id={THEO} size="S" />).container)?.className
      );
    });

    it('is left alone by S2 containers that size avatars without stacking them', () => {
      const {container} = render(
        <AvatarContext.Provider value={{size: 24}}>
          <PersonAvatar name="Theo Mensah" id={THEO} photo={null} />
        </AvatarContext.Provider>
      );

      expect(container.innerHTML).toBe(initialsMarkup({name: 'Theo Mensah', id: THEO}));
    });

    it('overlaps and outlines photos and initials alike', () => {
      const {container} = group([
        {id: MAYA, name: 'Maya Lindqvist', photo: PHOTO},
        {id: THEO, name: 'Theo Mensah', photo: null}
      ]);
      const [maya, theo] = Array.from(container.querySelectorAll<HTMLElement>('[role="group"] > *'));

      // One wrapper per person, directly in the group, each with the same overlap and ring.
      expect(maya?.className).toBe(theo?.className);
      expect(maya?.getAttribute('aria-hidden')).toBe('true');
      expect(theo?.getAttribute('aria-hidden')).toBe('true');
      // Not the ones a person gets outside a group.
      const alone = render(<PersonAvatar name="Maya Lindqvist" id={MAYA} photo={PHOTO} />);
      expect(root(alone.container).className).not.toBe(maya?.className);
    });
  });
});
