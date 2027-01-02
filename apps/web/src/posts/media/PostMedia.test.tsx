import {fireEvent, screen, waitFor, within} from '@testing-library/react';
import {I18nProvider} from 'react-aria-components';
import {describe, expect, it, vi} from 'vitest';
import {
  fileFixture,
  imageFixture,
  imagesFixture,
  linkPreviewFixture
} from '../../test/mediaFixtures';
import {renderComponent} from '../../test/renderComponent';
import {PostMedia} from './PostMedia';

const viewer = () => screen.findByRole('dialog', {name: 'Image viewer'});
const shownImage = (dialog: HTMLElement) => within(dialog).getByRole('img');
const status = (dialog: HTMLElement) => within(dialog).getByRole('status').textContent;

/** Makes the browser report that the reader prefers reduced motion. */
function preferReducedMotion() {
  // React Aria asks too, through the older addListener.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(prefers-reduced-motion: reduce)',
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {}
  }));
}

describe('PostMedia: the lightbox', () => {
  it('opens the chosen image at full size, with focus inside, saying which image it is', async () => {
    const images = imagesFixture(5);
    const {user} = renderComponent(<PostMedia attachments={images} />);

    await user.click(screen.getByRole('button', {name: 'Image 2 of 5'}));

    const dialog = await viewer();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(status(dialog)).toBe('Image 2 of 5');
    const described = document.getElementById(dialog.getAttribute('aria-describedby')!);
    expect(described?.textContent).toBe('Image 2 of 5');
    expect(shownImage(dialog).getAttribute('src')).toBe(images[1]!.urls.full);
    expect(shownImage(dialog).getAttribute('alt')).toBe('Image 2 of 5');
  });

  it('goes through the images with the arrow keys, from the last round to the first', async () => {
    const images = imagesFixture(3);
    const {user} = renderComponent(<PostMedia attachments={images} />);
    await user.click(screen.getByRole('button', {name: 'Image 3 of 3'}));
    const dialog = await viewer();

    await user.keyboard('{ArrowLeft}');
    expect(status(dialog)).toBe('Image 2 of 3');
    expect(shownImage(dialog).getAttribute('src')).toBe(images[1]!.urls.full);

    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(status(dialog)).toBe('Image 1 of 3');
    expect(shownImage(dialog).getAttribute('src')).toBe(images[0]!.urls.full);

    await user.tab();
    await user.keyboard('{ArrowLeft}');
    expect(status(dialog)).toBe('Image 3 of 3');
  });

  it('goes through them with the buttons at the sides, and with swipes', async () => {
    const images = imagesFixture(4);
    const {user} = renderComponent(<PostMedia attachments={images} />);
    await user.click(screen.getByRole('button', {name: 'Image 1 of 4'}));
    const dialog = await viewer();

    await user.click(within(dialog).getByRole('button', {name: 'Next image'}));
    expect(status(dialog)).toBe('Image 2 of 4');
    await user.click(within(dialog).getByRole('button', {name: 'Previous image'}));
    expect(status(dialog)).toBe('Image 1 of 4');

    const swipe = (fromX: number, toX: number) => {
      const image = shownImage(dialog);
      fireEvent.pointerDown(image, {pointerType: 'touch', clientX: fromX, clientY: 300});
      fireEvent.pointerUp(image, {pointerType: 'touch', clientX: toX, clientY: 310});
    };
    swipe(300, 150);
    expect(status(dialog)).toBe('Image 2 of 4');
    swipe(150, 300);
    expect(status(dialog)).toBe('Image 1 of 4');
    // Too short to be a swipe.
    swipe(300, 280);
    expect(status(dialog)).toBe('Image 1 of 4');
  });

  it('closes with Escape, and focus goes back to the image that opened it', async () => {
    const {user} = renderComponent(<PostMedia attachments={imagesFixture(5)} />);
    const opener = screen.getByRole('button', {name: 'Image 4 of 5, and 1 more'});
    await user.click(opener);
    const dialog = await viewer();
    await user.keyboard('{ArrowRight}');
    expect(status(dialog)).toBe('Image 5 of 5');

    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('closes with one Escape from its Close button, though Close’s tooltip shows', async () => {
    const {user} = renderComponent(<PostMedia attachments={imagesFixture(2)} />);
    const opener = screen.getByRole('button', {name: 'Image 1 of 2'});
    await user.click(opener);
    const dialog = await viewer();
    const close = within(dialog).getByRole('button', {name: 'Close'});
    while (document.activeElement !== close) await user.tab();
    // React Aria's tooltips take an Escape for themselves first: this one showed on focus.
    await waitFor(() =>
      expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Close')
    );

    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('closes with the close button too', async () => {
    const {user} = renderComponent(<PostMedia attachments={imagesFixture(2)} />);
    const opener = screen.getByRole('button', {name: 'Image 2 of 2'});
    await user.click(opener);

    await user.click(within(await viewer()).getByRole('button', {name: 'Close'}));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('offers the image to download', async () => {
    const image = imageFixture(7, {altText: 'The team on the roof terrace'});
    const {user} = renderComponent(<PostMedia attachments={[image]} />);

    await user.click(screen.getByRole('button', {name: 'The team on the roof terrace'}));

    const dialog = await viewer();
    const download = within(dialog).getByRole('link', {name: 'Download'});
    expect(download.getAttribute('href')).toBe(`${image.urls.full}?download=1`);
    expect(download.hasAttribute('download')).toBe(true);
    expect(shownImage(dialog).getAttribute('alt')).toBe('The team on the roof terrace');
    // One image: nothing to go through.
    expect(within(dialog).queryByRole('button', {name: 'Next image'})).toBeNull();
    expect(within(dialog).queryByRole('button', {name: 'Previous image'})).toBeNull();
  });

  it('plays an animated GIF, which can be paused', async () => {
    const gif = imageFixture(1, {animated: true, contentType: 'image/gif'});
    const {user} = renderComponent(<PostMedia attachments={[gif]} />);
    await user.click(screen.getByRole('button', {name: 'Image 1 of 1, GIF'}));
    const dialog = await viewer();
    const pause = within(dialog).getByRole('button', {name: 'Pause animation'});

    expect(shownImage(dialog).getAttribute('src')).toBe(gif.urls.full);
    expect(pause.hasAttribute('aria-pressed')).toBe(false);

    await user.click(pause);

    expect(shownImage(dialog).getAttribute('src')).toBe(gif.urls.large);
    // The same button, now offering the opposite.
    expect(pause.getAttribute('aria-label')).toBe('Play animation');
  });

  it('shows a GIF still when the reader prefers reduced motion, until they play it', async () => {
    preferReducedMotion();
    const gif = imageFixture(1, {animated: true, contentType: 'image/gif'});
    const {user} = renderComponent(<PostMedia attachments={[gif, imageFixture(2)]} />);
    await user.click(screen.getByRole('button', {name: 'Image 1 of 2, GIF'}));
    const dialog = await viewer();
    const play = within(dialog).getByRole('button', {name: 'Play animation'});

    expect(shownImage(dialog).getAttribute('src')).toBe(gif.urls.large);

    await user.click(play);

    expect(shownImage(dialog).getAttribute('src')).toBe(gif.urls.full);
    expect(play.getAttribute('aria-label')).toBe('Pause animation');
  });

  it('goes the other way in right-to-left languages: keys, swipes and chevrons', async () => {
    const images = imagesFixture(3);
    const chevron = (dialog: HTMLElement, name: string) =>
      within(dialog).getByRole('button', {name}).querySelector('svg')?.innerHTML;
    // Left to right, for comparison.
    const leftToRight = renderComponent(<PostMedia attachments={images} />);
    await leftToRight.user.click(screen.getByRole('button', {name: 'Image 1 of 3'}));
    let dialog = await viewer();
    const pointsLeft = chevron(dialog, 'Previous image');
    const pointsRight = chevron(dialog, 'Next image');
    expect(pointsLeft).not.toBe(pointsRight);
    leftToRight.unmount();

    const {user} = renderComponent(
      <I18nProvider locale="ar-AE">
        <PostMedia attachments={images} />
      </I18nProvider>
    );
    await user.click(screen.getByRole('button', {name: 'Image 1 of 3'}));
    dialog = await viewer();

    expect(dialog.getAttribute('dir')).toBe('rtl');
    // What comes next is on the left.
    expect(chevron(dialog, 'Previous image')).toBe(pointsRight);
    expect(chevron(dialog, 'Next image')).toBe(pointsLeft);
    await user.keyboard('{ArrowLeft}');
    expect(status(dialog)).toBe('Image 2 of 3');
    await user.keyboard('{ArrowRight}');
    expect(status(dialog)).toBe('Image 1 of 3');
    // A swipe to the right brings the next image in from the left.
    const image = shownImage(dialog);
    fireEvent.pointerDown(image, {pointerType: 'touch', clientX: 150, clientY: 300});
    fireEvent.pointerUp(image, {pointerType: 'touch', clientX: 300, clientY: 310});
    expect(status(dialog)).toBe('Image 2 of 3');
  });
});

describe('PostMedia: files', () => {
  it('lists files below the images, each a row that downloads it', () => {
    const files = [
      fileFixture(1, {name: 'Q3 report.pdf', size: 2_400_000}),
      fileFixture(2, {
        name: 'budget.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        size: 15_400
      })
    ];
    renderComponent(<PostMedia attachments={[files[0]!, imageFixture(3), files[1]!]} />);

    const list = screen.getByRole('list', {name: '2 files'});
    const links = within(list).getAllByRole('link');
    expect(links.map(link => link.getAttribute('aria-label'))).toEqual([
      'Download Q3 report.pdf, 2.4 MB',
      'Download budget.xlsx, 15 KB'
    ]);
    expect(links.map(link => link.getAttribute('href'))).toEqual(
      files.map(file => `${file.urls.full}?download=1`)
    );
    expect(links.every(link => link.hasAttribute('download'))).toBe(true);
    expect(within(links[0]!).getByText('2.4 MB')).toBeDefined();
    const grid = screen.getByRole('group', {name: '1 image'});
    expect(grid.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows its images in a smaller frame when given one, as a chat message’s', () => {
    renderComponent(
      <PostMedia
        attachments={[imageFixture(1, {width: 1200, height: 1600})]}
        imageSize={{maxWidth: 320, maxHeight: 320}}
      />
    );

    expect(screen.getByRole('button', {name: 'Image 1 of 1'}).style.width).toBe(
      'min(100%, 240px)'
    );
  });

  it('shows nothing for a post without media', () => {
    const {container} = renderComponent(<PostMedia attachments={[]} linkPreview={null} />);

    expect(container.textContent).toBe('');
  });
});

describe('PostMedia: link previews', () => {
  it('is one link, opening the page in a new tab without telling it where the reader came from', () => {
    const preview = linkPreviewFixture();
    renderComponent(<PostMedia attachments={[]} linkPreview={preview} />);

    const card = screen.getByRole('link', {name: 'Northwind moves to Leeds (opens in a new tab)'});
    expect(card.getAttribute('href')).toBe(preview.url);
    // Inline, inside the title's span: a div there is invalid HTML.
    expect(within(card).getByText('(opens in a new tab)').tagName).toBe('SPAN');
    expect(card.getAttribute('target')).toBe('_blank');
    expect(card.getAttribute('rel')).toBe('noopener noreferrer');
    const description = card
      .getAttribute('aria-describedby')!
      .split(' ')
      .map(id => document.getElementById(id)?.textContent)
      .join(' ');
    expect(description).toBe(
      'Example News The new office opens in March, with room for every team.'
    );
    // Its image is Beacon's copy, never the site's.
    expect(card.querySelector('img')?.getAttribute('src')).toBe(preview.image!.url);
  });

  it('puts a wide image above the text, and any other beside it', () => {
    const {rerender} = renderComponent(
      <PostMedia attachments={[]} linkPreview={linkPreviewFixture()} />
    );
    const layout = () =>
      screen.getByRole('link').querySelector('[data-layout]')?.getAttribute('data-layout');
    expect(layout()).toBe('wide');

    const square = linkPreviewFixture({
      image: {url: '/api/v1/media/logo/large', width: 400, height: 400, placeholder: null}
    });
    rerender(<PostMedia attachments={[]} linkPreview={square} />);
    expect(layout()).toBe('side');

    rerender(<PostMedia attachments={[]} linkPreview={linkPreviewFixture({image: null})} />);
    expect(layout()).toBe('text');
  });

  it('shows what was fetched as plain text, with the host name when there is no site name', () => {
    const preview = linkPreviewFixture({
      url: 'https://www.example.org/page',
      siteName: null,
      title: '<b>Bold</b> & <script>alert(1)</script>',
      description: null
    });
    renderComponent(<PostMedia attachments={[]} linkPreview={preview} />);

    const card = screen.getByRole('link');
    expect(card.querySelector('b, script')).toBeNull();
    expect(card.textContent).toContain('<b>Bold</b> & <script>alert(1)</script>');
    expect(card.textContent).toContain('example.org');
  });

  it('never loads an image from the linked site, even if one were offered', () => {
    const preview = linkPreviewFixture({
      image: {url: 'https://news.example/og.png', width: 1200, height: 630, placeholder: null}
    });
    renderComponent(<PostMedia attachments={[]} linkPreview={preview} />);

    expect(screen.getByRole('link').querySelector('img')?.hasAttribute('src')).toBe(false);
  });

  it('isn’t shown with attachments, nor for an address that isn’t http or https', () => {
    const {rerender} = renderComponent(
      <PostMedia attachments={[fileFixture(1)]} linkPreview={linkPreviewFixture()} />
    );
    expect(screen.queryByRole('link', {name: /opens in a new tab/})).toBeNull();

    rerender(
      <PostMedia attachments={[]} linkPreview={linkPreviewFixture({url: 'javascript:alert(1)'})} />
    );
    expect(screen.queryByRole('link')).toBeNull();
  });
});
