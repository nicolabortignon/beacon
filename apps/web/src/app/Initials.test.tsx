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
});

describe('initialsOf', () => {
  it('takes the first letters of the first and last names', () => {
    expect(initialsOf('Maya Lindqvist')).toBe('ML');
    expect(initialsOf('Ana María de la Cruz')).toBe('AC');
    expect(initialsOf('Cher')).toBe('C');
  });
});
