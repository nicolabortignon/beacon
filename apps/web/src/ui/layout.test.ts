import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {describe, expect, it} from 'vitest';
import {autoColumns, measure, pageInset} from './layout' with {type: 'macro'};

// The atomic classes a style sets, without the marker each style() call adds for itself.
function classes(styles: string): string[] {
  return styles
    .split(' ')
    .filter(name => name !== '' && !name.startsWith('-macro-static-'))
    .sort();
}

describe('measure', () => {
  it('caps a text block at 66ch', () => {
    const shared = style({font: 'body', ...measure()});
    const written = style({font: 'body', maxWidth: '[66ch]'});
    expect(classes(shared)).toEqual(classes(written));
  });

  it('takes the smaller of the measure and a width it is given', () => {
    const shared = style({...measure('85%')});
    const written = style({maxWidth: '[min(85%, 66ch)]'});
    expect(classes(shared)).toEqual(classes(written));
    expect(classes(shared)).not.toEqual(classes(style({...measure()})));
  });
});

describe('autoColumns', () => {
  it('lays out as many columns of at least the width as fit, never wider than the grid', () => {
    const shared = style({...autoColumns(240), gap: 16});
    const written = style({
      display: 'grid',
      gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 15rem), 1fr))',
      gap: 16
    });
    expect(classes(shared)).toEqual(classes(written));
  });
});

describe('pageInset', () => {
  it('is the page’s side padding: 16, then 32 from md', () => {
    const shared = style({...pageInset()});
    const written = style({paddingX: {default: 16, md: 32}});
    expect(classes(shared)).toEqual(classes(written));
  });
});
