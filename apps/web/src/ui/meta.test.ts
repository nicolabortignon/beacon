import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {describe, expect, it} from 'vitest';
import {metaFont} from './meta' with {type: 'macro'};

// The atomic classes a style sets, without the marker each style() call adds for itself.
function classes(styles: string): string[] {
  return styles
    .split(' ')
    .filter(name => name !== '' && !name.startsWith('-macro-static-'))
    .sort();
}

describe('metaFont', () => {
  it('spreads into style() as Geist Mono at 12px on a 16px line', () => {
    const shared = style({...metaFont(), color: 'gray-700'});
    const written = style({
      fontFamily: '--beacon-font-mono',
      fontSize: '[12px]',
      lineHeight: '[16px]',
      color: 'gray-700'
    });
    expect(classes(shared)).toEqual(classes(written));
  });
});
