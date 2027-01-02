// @vitest-environment jsdom
// A post's images as its card shows them (Mirfak): those its body places, where it places them, the
// rest in the grid, and one viewer for both, paging through the placed images in body order, then
// the grid's.

import { parseBeaconMarkdown, type Attachment } from '@beacon/core';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { attachmentFixture } from '../../test/fixtures';
import { usePostImages } from './usePostImages';

afterEach(cleanup);

const A = '0190a3c4-5e6f-7a8b-9c0d-00000000000a';
const B = '0190a3c4-5e6f-7a8b-9c0d-00000000000b';
const C = '0190a3c4-5e6f-7a8b-9c0d-00000000000c';
const F = '0190a3c4-5e6f-7a8b-9c0d-00000000000f';

const file = attachmentFixture(F, { kind: 'file', name: 'notes.pdf', contentType: 'application/pdf', width: null, height: null });
const attachments: Attachment[] = [attachmentFixture(A), attachmentFixture(B), file, attachmentFixture(C)];

const ids = (images: readonly Attachment[]) => images.map((image) => image.id);

/** The hook as the post card runs it: the body parsed once, as the card memoises it. */
function setUp(body: string, list: readonly Attachment[] = attachments) {
  return renderHook(({ blocks, items }) => usePostImages(blocks, items), { initialProps: { blocks: parseBeaconMarkdown(body), items: list } });
}

describe('usePostImages for a post without image blocks', () => {
  it('shows every image in the grid, as before, and opens the viewer on the one pressed', () => {
    const { result } = setUp('Photos from the offsite');
    expect(ids(result.current.grid)).toEqual([A, B, C]);
    expect(ids(result.current.viewerImages)).toEqual([A, B, C]);
    expect(result.current.viewerIndex).toBeNull();
    act(() => result.current.openGrid(1));
    expect(result.current.viewerIndex).toBe(1);
    act(() => result.current.closeViewer());
    expect(result.current.viewerIndex).toBeNull();
  });
});

describe('usePostImages for a post that places images', () => {
  const body = `The new office:\n![Reception](attachment:${C})\nand the kitchen\n\n> ![Kitchen](attachment:${A})`;

  it('gives the grid only the images the body doesn’t place', () => {
    const { result } = setUp(body);
    expect(result.current.placedImage(C)?.id).toBe(C);
    expect(result.current.placedImage(A)?.id).toBe(A);
    expect(ids(result.current.grid)).toEqual([B]);
  });

  it('pages the viewer through the placed images in body order, then the grid’s', () => {
    const { result } = setUp(body);
    expect(ids(result.current.viewerImages)).toEqual([C, A, B]);
  });

  it('opens the viewer on a placed image at its place in body order', () => {
    const { result } = setUp(body);
    act(() => result.current.openPlaced(A));
    expect(result.current.viewerIndex).toBe(1);
    act(() => result.current.openPlaced(C));
    expect(result.current.viewerIndex).toBe(0);
  });

  it('opens the viewer on a grid image after the placed ones', () => {
    const { result } = setUp(body);
    act(() => result.current.openGrid(0));
    expect(result.current.viewerIndex).toBe(2);
  });

  it('places nothing for a block whose attachment isn’t one of the post’s images: a file, or another ID', () => {
    const { result } = setUp(`![Notes](attachment:${F})\n\n![Elsewhere](attachment:0190a3c4-5e6f-7a8b-9c0d-000000000099)`);
    expect(result.current.placedImage(F)).toBeUndefined();
    expect(result.current.placedImage('0190a3c4-5e6f-7a8b-9c0d-000000000099')).toBeUndefined();
    expect(ids(result.current.grid)).toEqual([A, B, C]);
    act(() => result.current.openPlaced(F));
    expect(result.current.viewerIndex).toBeNull();
  });

  it('closes the viewer when the image it shows leaves the post', () => {
    const { result, rerender } = setUp(body);
    act(() => result.current.openPlaced(A));
    rerender({ blocks: parseBeaconMarkdown(body.replace(`\n\n> ![Kitchen](attachment:${A})`, '')), items: attachments.filter((item) => item.id !== A) });
    expect(result.current.viewerIndex).toBeNull();
  });

  it('keeps what the body renderer uses the same while the viewer opens and closes, so the body doesn’t redraw', () => {
    const { result } = setUp(body);
    const { placedImage, openPlaced, viewerImages } = result.current;
    act(() => result.current.openGrid(0));
    act(() => result.current.closeViewer());
    expect(result.current.placedImage).toBe(placedImage);
    expect(result.current.openPlaced).toBe(openPlaced);
    expect(result.current.viewerImages).toBe(viewerImages);
  });

  it('places an image once, at its first block, as the web does', () => {
    const blocks = parseBeaconMarkdown(`![First](attachment:${A})\n\n![Again](attachment:${A})`);
    const { result } = renderHook(() => usePostImages(blocks, attachments));
    const [first, again] = blocks;
    expect(first?.type === 'image' && result.current.isFirstPlacement(first)).toBe(true);
    expect(again?.type === 'image' && result.current.isFirstPlacement(again)).toBe(false);
  });

  it('names a placed image in the viewer by its block’s alt text, as the body does', () => {
    const { result } = setUp(body);
    expect(result.current.viewerImages.map((image) => image.altText)).toEqual(['Reception', 'Kitchen', '']);
  });
});
