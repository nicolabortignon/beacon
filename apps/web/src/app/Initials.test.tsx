import {initialsHueFor, initialsHues} from '@beacon/tokens';
import {render} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {Initials, initialsOf} from './Initials';

const MAYA = '0190a5d2-0000-7000-8000-000000000001';
const THEO = '0190a5d2-0000-7000-8000-000000000003';

const circle = (container: HTMLElement) => container.firstElementChild as HTMLElement;

describe('Initials', () => {
  it('shows the initials, hidden from screen readers (the name is always next to them)', () => {
    const {container} = render(<Initials name="Maya Lindqvist" id={MAYA} />);

    expect(circle(container).textContent).toBe('ML');
    expect(circle(container).getAttribute('aria-hidden')).toBe('true');
  });

  it('shows only the first initial at the small size, in the same colour', () => {
    const small = render(<Initials name="Maya Lindqvist" id={MAYA} size="S" />);
    const medium = render(<Initials name="Maya Lindqvist" id={MAYA} />);

    expect(circle(small.container).textContent).toBe('M');
    expect(circle(small.container).dataset.hue).toBe(circle(medium.container).dataset.hue);
    expect(circle(small.container).className).not.toBe(circle(medium.container).className);
  });

  it('has the sizes of S2’s UserCard avatars, 48 and 64px, with both initials', () => {
    const sizes = (['S', 'M', 'card-S', 'card-M', 'L'] as const).map(
      size => render(<Initials name="Maya Lindqvist" id={MAYA} size={size} />).container
    );

    expect(new Set(sizes.map(container => circle(container).className)).size).toBe(5);
    for (const container of sizes.slice(1)) expect(circle(container).textContent).toBe('ML');
    const generic = render(<Initials name="李小龍" size="card-M" />).container;
    expect(circle(generic).querySelector('svg')).not.toBeNull();
  });

  it('sets them on the Spectrum hue picked from the person’s ID', () => {
    const {container} = render(<Initials name="Maya Lindqvist" id={MAYA} />);

    expect(circle(container).dataset.hue).toBe(initialsHueFor(MAYA));
    expect(initialsHues).toContain(circle(container).dataset.hue);
  });

  it('gives a person the same colour every time, whatever their name says', () => {
    const first = render(<Initials name="Maya Lindqvist" id={MAYA} />);
    const renamed = render(<Initials name="Maya Berg" id={MAYA} size="L" />);

    expect(circle(renamed.container).dataset.hue).toBe(circle(first.container).dataset.hue);
  });

  it('tells two people apart when their IDs pick different hues', () => {
    expect(initialsHueFor(MAYA)).not.toBe(initialsHueFor(THEO));
    const maya = render(<Initials name="Maya Lindqvist" id={MAYA} />);
    const theo = render(<Initials name="Theo Mensah" id={THEO} />);

    expect(circle(maya.container).dataset.hue).not.toBe(circle(theo.container).dataset.hue);
    expect(circle(maya.container).className).not.toBe(circle(theo.container).className);
  });

  it('stays grey without an ID', () => {
    const {container} = render(<Initials name="Maya Lindqvist" />);

    expect(circle(container).dataset.hue).toBeUndefined();
  });

  it('shows a generic person on a neutral circle for a name without Latin letters', () => {
    for (const name of ['李小龍', 'Ἀλέξανδρος', 'Александр Пушкин', '🦊', '   ']) {
      const {container, unmount} = render(<Initials name={name} id={MAYA} />);

      expect(circle(container).textContent).toBe('');
      expect(circle(container).querySelector('svg')).not.toBeNull();
      expect(circle(container).dataset.hue).toBeUndefined();
      expect(circle(container).getAttribute('aria-hidden')).toBe('true');
      unmount();
    }
  });

  it('keeps the same circle, at both sizes, for the generic person', () => {
    const initials = render(<Initials name="Maya Lindqvist" size="L" />);
    const generic = render(<Initials name="李小龍" size="L" />);

    expect(circle(generic.container).className).toBe(circle(initials.container).className);
    const small = render(<Initials name="李小龍" />);
    const icon = (container: HTMLElement) => circle(container).querySelector('svg')?.getAttribute('class');
    expect(icon(generic.container)).not.toBe(icon(small.container));
  });
});

describe('initialsOf', () => {
  it('takes the first letters of the first and last names', () => {
    expect(initialsOf('Ada Lovelace')).toBe('AL');
    expect(initialsOf('  ada   byron lovelace ')).toBe('AL');
    expect(initialsOf('Maya Lindqvist')).toBe('ML');
    expect(initialsOf('Ana María de la Cruz')).toBe('AC');
    expect(initialsOf('Cher')).toBe('C');
  });

  it('counts accented and other Latin-script letters as Latin', () => {
    expect(initialsOf('élodie durand')).toBe('ÉD');
    expect(initialsOf('e\u0301lodie')).toBe('É');
    expect(initialsOf('Łukasz Żuk')).toBe('ŁŻ');
    expect(initialsOf('Nguyễn Văn An')).toBe('NA');
  });

  it('gives no initials for a name without Latin letters (Spectrum: Latin script only)', () => {
    expect(initialsOf('李小龍')).toBeNull();
    expect(initialsOf('Ἀλέξανδρος')).toBeNull();
    expect(initialsOf('Александр Пушкин')).toBeNull();
    expect(initialsOf('محمد علي')).toBeNull();
    expect(initialsOf('🦊')).toBeNull();
    expect(initialsOf('🦊 🐻')).toBeNull();
    expect(initialsOf('   ')).toBeNull();
  });

  it('skips words that start with another script, or have no letters', () => {
    expect(initialsOf('😀 Smile')).toBe('S');
    expect(initialsOf('Maya 李')).toBe('M');
    expect(initialsOf('(Maya) Lindqvist')).toBe('ML');
  });
});
