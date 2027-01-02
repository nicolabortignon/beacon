import { describe, expect, it } from 'vitest';
import { parseBeaconMarkdown } from './markdown';
import { type Attachment, placedImages } from './media';

function attachment(id: string, kind: Attachment['kind'] = 'image'): Attachment {
  return {
    id,
    kind,
    name: `${id}.${kind === 'image' ? 'jpg' : 'pdf'}`,
    contentType: kind === 'image' ? 'image/jpeg' : 'application/pdf',
    size: 1000,
    width: kind === 'image' ? 800 : null,
    height: kind === 'image' ? 600 : null,
    animated: false,
    placeholder: null,
    altText: '',
    urls: { full: `/api/v1/media/${id}/full`, large: null, thumb: null },
  };
}

const [A, B, C, D] = ['a', 'b', 'c', 'd'].map((n) => `01940000-0000-7000-8000-00000000000${n}`) as [string, string, string, string];
const FILE = '01940000-0000-7000-8000-0000000000ff';

const ids = (items: readonly Attachment[]) => items.map((item) => item.id);

describe('placedImages', () => {
  const attachments = [attachment(A), attachment(B), attachment(FILE, 'file'), attachment(C), attachment(D)];

  it('puts the images the body places first, in body order, and the rest in the grid', () => {
    const blocks = parseBeaconMarkdown(`Intro\n\n![c](attachment:${C})\n\n> ![a](attachment:${A})`);
    const { placed, grid } = placedImages(blocks, attachments);
    expect(ids(placed)).toStrictEqual([C, A]);
    expect(ids(grid)).toStrictEqual([B, D]);
  });

  it('counts an image placed twice once, at its first place', () => {
    const blocks = parseBeaconMarkdown(`![b](attachment:${B})\n\n![a](attachment:${A})\n\n![b again](attachment:${B})`);
    expect(ids(placedImages(blocks, attachments).placed)).toStrictEqual([B, A]);
  });

  it('places nothing that is not one of the post’s images: files and unknown IDs stay out', () => {
    const blocks = parseBeaconMarkdown(`![f](attachment:${FILE})\n\n![x](attachment:01940000-0000-7000-8000-000000000099)`);
    const { placed, grid } = placedImages(blocks, attachments);
    expect(placed).toStrictEqual([]);
    expect(ids(grid)).toStrictEqual([A, B, C, D]);
  });

  it('leaves an old post’s images in the grid, in display order', () => {
    const { placed, grid } = placedImages(parseBeaconMarkdown('Just text'), attachments);
    expect(placed).toStrictEqual([]);
    expect(ids(grid)).toStrictEqual([A, B, C, D]);
  });

  it('finds image blocks inside list items', () => {
    const blocks = parseBeaconMarkdown(`- one\n- ![d](attachment:${D})`);
    expect(ids(placedImages(blocks, attachments).placed)).toStrictEqual([D]);
  });
});
