import {fireEvent, screen, within} from '@testing-library/react';
import {rgbaToThumbHash} from 'thumbhash';
import {describe, expect, it, vi} from 'vitest';
import {imageFixture, imagesFixture} from '../../test/mediaFixtures';
import {renderComponent} from '../../test/renderComponent';
import {ImageGrid} from './ImageGrid';

const grid = () => screen.getByRole('group', {name: /^\d+ images?$/});
const cells = () => within(grid()).getAllByRole('button');
const names = () => cells().map(cell => cell.getAttribute('aria-label'));
const sources = () =>
  within(grid())
    .getAllByRole('presentation')
    .map(img => img.getAttribute('src'));

function thumbHash(): string {
  const rgba = new Uint8Array(8 * 8 * 4).fill(180);
  return btoa(String.fromCharCode(...rgbaToThumbHash(8, 8, rgba)));
}

describe('ImageGrid', () => {
  it('shows one image large, at its own shape and no taller than 480 pixels', () => {
    const image = imageFixture(1, {width: 1200, height: 1600});
    renderComponent(<ImageGrid images={[image]} onOpen={() => {}} />);

    expect(grid().dataset.layout).toBe('single');
    expect(names()).toEqual(['Image 1 of 1']);
    expect(sources()).toEqual([image.urls.large]);
    const frame = cells()[0]!;
    expect(frame.style.aspectRatio).toBe('1200 / 1600');
    // Tall images are narrower, so they stay within 480 pixels.
    expect(frame.style.width).toBe('min(100%, 360px)');
  });

  it('shows two side by side, large', () => {
    const images = imagesFixture(2);
    renderComponent(<ImageGrid images={images} onOpen={() => {}} />);

    expect(grid().dataset.layout).toBe('pair');
    expect(names()).toEqual(['Image 1 of 2', 'Image 2 of 2']);
    expect(sources()).toEqual(images.map(image => image.urls.large));
  });

  it('shows three as one large and two small ones, which use thumbnails', () => {
    const images = imagesFixture(3);
    renderComponent(<ImageGrid images={images} onOpen={() => {}} />);

    expect(grid().dataset.layout).toBe('triple');
    expect(names()).toEqual(['Image 1 of 3', 'Image 2 of 3', 'Image 3 of 3']);
    expect(sources()).toEqual([
      images[0]!.urls.large,
      images[1]!.urls.thumb,
      images[2]!.urls.thumb
    ]);
  });

  it('shows four as two by two, with thumbnails', () => {
    const images = imagesFixture(4);
    renderComponent(<ImageGrid images={images} onOpen={() => {}} />);

    expect(grid().dataset.layout).toBe('quad');
    expect(names()).toEqual(['Image 1 of 4', 'Image 2 of 4', 'Image 3 of 4', 'Image 4 of 4']);
    expect(sources()).toEqual(images.map(image => image.urls.thumb));
  });

  it.each([
    [5, 1],
    [6, 2],
    [7, 3]
  ])('shows %i as two by two, the last saying how many more', (count, more) => {
    renderComponent(<ImageGrid images={imagesFixture(count)} onOpen={() => {}} />);

    expect(grid().dataset.layout).toBe('quad');
    expect(cells()).toHaveLength(4);
    expect(names().at(-1)).toBe(`Image 4 of ${count}, and ${more} more`);
    expect(within(cells()[3]!).getByText(`+${more}`)).toBeDefined();
  });

  it('names images by their descriptions, where they have them', () => {
    const images = [
      imageFixture(1, {altText: 'The new office from the canal'}),
      imageFixture(2),
      imageFixture(3, {altText: 'The roof terrace'}),
      imageFixture(4),
      imageFixture(5)
    ];
    renderComponent(<ImageGrid images={images} onOpen={() => {}} />);

    expect(names()).toEqual([
      'The new office from the canal',
      'Image 2 of 5',
      'The roof terrace',
      'Image 4 of 5, and 1 more'
    ]);
  });

  it('opens the image that was chosen', async () => {
    const onOpen = vi.fn();
    const {user} = renderComponent(<ImageGrid images={imagesFixture(6)} onOpen={onOpen} />);

    await user.click(cells()[1]!);
    await user.click(cells()[3]!);
    cells()[0]!.focus();
    await user.keyboard('{Enter}');

    expect(onOpen.mock.calls).toEqual([[1], [3], [0]]);
  });

  it('shows animated GIFs as stills, marked as GIFs', () => {
    const gif = imageFixture(1, {animated: true, contentType: 'image/gif', name: 'wave.gif'});
    renderComponent(<ImageGrid images={[gif, imageFixture(2)]} onOpen={() => {}} />);

    expect(within(cells()[0]!).getByText('GIF')).toBeDefined();
    expect(names()[0]).toBe('Image 1 of 2, GIF');
    expect(sources()[0]).toBe(gif.urls.large);
    expect(within(cells()[1]!).queryByText('GIF')).toBeNull();
  });

  it('sets each image’s size and keeps its blurred placeholder until it loads', () => {
    const image = imageFixture(1, {width: 4000, height: 3000, placeholder: thumbHash()});
    renderComponent(<ImageGrid images={[image, imageFixture(2)]} onOpen={() => {}} />);

    const [img] = within(grid()).getAllByRole('presentation');
    expect(img!.getAttribute('width')).toBe('1600');
    expect(img!.getAttribute('height')).toBe('1200');
    expect(img!.getAttribute('loading')).toBe('lazy');
    const frame = img!.parentElement!;
    expect(frame.style.backgroundImage).toMatch(/^url\("?data:image\/png;base64,/);

    fireEvent.load(img!);

    expect(frame.style.backgroundImage).toBe('');
  });
});
