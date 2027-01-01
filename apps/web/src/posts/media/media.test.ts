import {rgbaToThumbHash} from 'thumbhash';
import {describe, expect, it} from 'vitest';
import {
  fileIconName,
  formatFileSize,
  gridLayout,
  imageSrcSet,
  isLocalSource,
  placeholderUrl,
  variantWidth
} from './media';

/** The base64 ThumbHash of a small image of one colour, as the server would send it. */
function solidThumbHash(r: number, g: number, b: number): string {
  const size = 8;
  const rgba = new Uint8Array(size * size * 4);
  for (let pixel = 0; pixel < size * size; pixel++) rgba.set([r, g, b, 255], pixel * 4);
  return btoa(String.fromCharCode(...rgbaToThumbHash(size, size, rgba)));
}

describe('placeholderUrl', () => {
  it('draws the ThumbHash as a PNG data URL, which loads nothing from anywhere', () => {
    expect(placeholderUrl(solidThumbHash(200, 80, 40))).toMatch(/^data:image\/png;base64,/);
  });

  it('has nothing for a missing or unreadable ThumbHash', () => {
    expect(placeholderUrl(null)).toBeNull();
    expect(placeholderUrl('')).toBeNull();
    expect(placeholderUrl('not base64!')).toBeNull();
  });
});

describe('isLocalSource', () => {
  it('allows Beacon’s own paths, the reader’s own copies and drawn placeholders, nothing else', () => {
    expect(isLocalSource('/api/v1/media/0190/large')).toBe(true);
    expect(isLocalSource(`blob:${window.location.origin}/1234`)).toBe(true);
    expect(isLocalSource('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(isLocalSource('https://elsewhere.example/og.png')).toBe(false);
    expect(isLocalSource('//elsewhere.example/og.png')).toBe(false);
    expect(isLocalSource('/\\elsewhere.example/og.png')).toBe(false);
    expect(isLocalSource('blob:https://elsewhere.example/1234')).toBe(false);
    expect(isLocalSource('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isLocalSource('javascript:alert(1)')).toBe(false);
    expect(isLocalSource('')).toBe(false);
  });

  it('isn’t fooled by the tabs and line breaks that address parsing drops', () => {
    for (const gap of ['\t', '\n', '\r']) {
      expect(isLocalSource(`/${gap}/elsewhere.example/og.png`)).toBe(false);
      expect(isLocalSource(`${gap}//elsewhere.example/og.png`)).toBe(false);
      expect(isLocalSource(`/\\${gap}elsewhere.example/og.png`)).toBe(false);
    }
  });
});

describe('gridLayout', () => {
  const describeLayout = (count: number) => {
    const {kind, cells} = gridLayout(count);
    return {
      kind,
      cells: cells.map(({index, variant, more}) => `${index}:${variant}${more ? `+${more}` : ''}`)
    };
  };

  it('shows one image large, at its own shape', () => {
    expect(describeLayout(1)).toEqual({kind: 'single', cells: ['0:large']});
  });

  it('shows two side by side, large', () => {
    expect(describeLayout(2)).toEqual({kind: 'pair', cells: ['0:large', '1:large']});
  });

  it('shows three as one large and two small ones stacked', () => {
    expect(describeLayout(3)).toEqual({kind: 'triple', cells: ['0:large', '1:thumb', '2:thumb']});
  });

  it('shows four as two by two', () => {
    expect(describeLayout(4)).toEqual({
      kind: 'quad',
      cells: ['0:thumb', '1:thumb', '2:thumb', '3:thumb']
    });
  });

  it('shows five or more as two by two, the last saying how many more there are', () => {
    expect(describeLayout(5)).toEqual({
      kind: 'quad',
      cells: ['0:thumb', '1:thumb', '2:thumb', '3:thumb+1']
    });
    expect(describeLayout(7)).toEqual({
      kind: 'quad',
      cells: ['0:thumb', '1:thumb', '2:thumb', '3:thumb+3']
    });
  });

  it('has no cells without images', () => {
    expect(describeLayout(0)).toEqual({kind: 'none', cells: []});
  });
});

describe('variantWidth', () => {
  it('is the width of a variant, which is never scaled up', () => {
    expect(variantWidth({width: 4000, height: 3000}, 'large')).toBe(1600);
    expect(variantWidth({width: 3000, height: 4000}, 'large')).toBe(1200);
    expect(variantWidth({width: 4000, height: 3000}, 'thumb')).toBe(400);
    expect(variantWidth({width: 300, height: 200}, 'large')).toBe(300);
    expect(variantWidth({width: 5000, height: 2500}, 'full')).toBe(4096);
  });
});

describe('imageSrcSet', () => {
  const urls = {full: '/m/1/full', large: '/m/1/large', thumb: '/m/1/thumb'};

  it('offers the thumbnail and the large image by their true widths', () => {
    expect(imageSrcSet({width: 1000, height: 2000, urls})).toBe('/m/1/thumb 200w, /m/1/large 800w');
  });

  it('offers nothing from another site, or an address a srcset would misread', () => {
    const elsewhere = {...urls, large: 'https://elsewhere.example/x'};
    expect(imageSrcSet({width: 4000, height: 3000, urls: elsewhere})).toBeUndefined();
    const misread = {...urls, large: '/m/1/a,b'};
    expect(imageSrcSet({width: 4000, height: 3000, urls: misread})).toBeUndefined();
  });
});

describe('formatFileSize', () => {
  it('uses bytes, KB, MB or GB, in British English', () => {
    expect(formatFileSize(0)).toBe('0 bytes');
    expect(formatFileSize(1)).toBe('1 byte');
    expect(formatFileSize(999)).toBe('999 bytes');
    expect(formatFileSize(1_000)).toBe('1 KB');
    expect(formatFileSize(15_400)).toBe('15 KB');
    expect(formatFileSize(2_400_000)).toBe('2.4 MB');
    expect(formatFileSize(104_857_600)).toBe('105 MB');
    expect(formatFileSize(1_500_000_000)).toBe('1.5 GB');
  });
});

describe('fileIconName', () => {
  it('picks an icon by type, then by extension', () => {
    expect(fileIconName('application/pdf', 'a.pdf')).toBe('document');
    expect(fileIconName('text/plain', 'notes.txt')).toBe('document');
    expect(
      fileIconName(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'budget.xlsx'
      )
    ).toBe('spreadsheet');
    expect(fileIconName('text/csv', 'export.csv')).toBe('spreadsheet');
    expect(fileIconName('application/vnd.ms-powerpoint', 'deck.ppt')).toBe('presentation');
    expect(fileIconName('application/zip', 'photos.zip')).toBe('archive');
    expect(fileIconName('video/mp4', 'demo.mp4')).toBe('video');
    expect(fileIconName('audio/mpeg', 'call.mp3')).toBe('audio');
    expect(fileIconName('image/svg+xml', 'logo.svg')).toBe('image');
    expect(fileIconName('application/octet-stream', 'deck.key')).toBe('presentation');
    expect(fileIconName('application/octet-stream', 'main.rs')).toBe('code');
    expect(fileIconName('application/octet-stream', 'mystery')).toBe('file');
  });
});
