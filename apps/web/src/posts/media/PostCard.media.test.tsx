import {fireEvent, screen, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {postFixture} from '../../test/fixtures';
import {
  fileFixture,
  imageFixture,
  imagesFixture,
  linkPreviewFixture,
  mediaId
} from '../../test/mediaFixtures';
import {renderComponent} from '../../test/renderComponent';
import {PostCard} from '../PostCard';
import {loadLightbox} from './loadLightbox';

// The viewer loads in a chunk of its own the first time an image is opened, inside the test's
// one-second wait for it. It loads here, before any test. Lightbox.load.test.tsx tests the loading
// itself.
await loadLightbox();

describe('PostCard: media', () => {
  it('shows the post’s images and files below its text', () => {
    const post = postFixture(1, {
      body: 'Photos from the offsite',
      attachments: [...imagesFixture(3), fileFixture(9, {name: 'agenda.pdf'})]
    });
    renderComponent(<PostCard post={post} />);

    const article = screen.getByRole('article');
    const grid = within(article).getByRole('group', {name: '3 images'});
    const names = within(grid)
      .getAllByRole('button')
      .map(cell => cell.getAttribute('aria-label'));
    expect(names).toEqual([
      'Image 1 of 3',
      'Image 2 of 3',
      'Image 3 of 3'
    ]);
    expect(within(article).getByRole('link', {name: /^Download agenda\.pdf/})).toBeDefined();
    const text = within(article).getByText('Photos from the offsite');
    expect(text.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows a post of attachments alone, without text', () => {
    renderComponent(<PostCard post={postFixture(1, {body: '', attachments: imagesFixture(1)})} />);

    expect(screen.getByRole('button', {name: 'Image 1 of 1'})).toBeDefined();
  });

  it('shows the link preview', () => {
    renderComponent(
      <PostCard
        post={postFixture(1, {
          body: 'See https://news.example/articles/office-move',
          linkPreview: linkPreviewFixture()
        })}
      />
    );

    expect(
      screen.getByRole('link', {name: 'Northwind moves to Leeds (opens in a new tab)'})
    ).toBeDefined();
  });

  describe('images placed in the text', () => {
    // Four images and a file: the body places the third, then the first (with no description).
    const attachments = [
      imageFixture(1),
      imageFixture(2, {altText: 'Grid two'}),
      imageFixture(3),
      fileFixture(9, {name: 'agenda.pdf'}),
      imageFixture(4)
    ];
    const body = [
      'Our new office:',
      `![The new office](attachment:${mediaId(3)})`,
      'And the view:',
      '',
      `![](attachment:${mediaId(1)})`,
      '',
      'More below.'
    ].join('\n');

    it('shows each where it is, named by its alt text, and the rest in the grid', () => {
      renderComponent(<PostCard post={postFixture(1, {body, attachments})} />);

      const article = screen.getByRole('article');
      const office = within(article).getByRole('button', {name: 'The new office'});
      const unnamed = within(article).getByRole('button', {name: 'Image'});
      const intro = within(article).getByText('Our new office:');
      const view = within(article).getByText('And the view:');
      const after = within(article).getByText('More below.');
      const follows = (a: Node, b: Node) =>
        Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      expect(follows(intro, office) && follows(office, view)).toBe(true);
      expect(follows(view, unnamed) && follows(unnamed, after)).toBe(true);
      // The button names the image; the picture inside is presentational.
      expect(office.querySelector('img')?.getAttribute('src')).toBe(
        `/api/v1/media/${mediaId(3)}/large`
      );
      expect(office.querySelector('img')?.getAttribute('alt')).toBe('');

      const grid = within(article).getByRole('group', {name: '2 images'});
      expect(
        within(grid)
          .getAllByRole('button')
          .map(cell => cell.getAttribute('aria-label'))
      ).toEqual(['Grid two', 'Image 2 of 2']);
      expect(follows(after, grid)).toBe(true);
      expect(within(article).getByRole('link', {name: /^Download agenda\.pdf/})).toBeDefined();
    });

    it('names a placed image without alt text by its attachment’s description, as the grid does', () => {
      const described = [imageFixture(1, {altText: 'The lobby'}), imageFixture(3)];
      renderComponent(<PostCard post={postFixture(1, {body, attachments: described})} />);

      expect(screen.getByRole('button', {name: 'The lobby'})).toBeDefined();
      expect(screen.getByRole('button', {name: 'The new office'})).toBeDefined();
    });

    it('opens the viewer on the placed images in body order, then the grid’s', async () => {
      renderComponent(<PostCard post={postFixture(1, {body, attachments})} />);

      fireEvent.click(screen.getByRole('button', {name: 'The new office'}));
      const dialog = await screen.findByRole('dialog', {name: 'Image viewer'});
      const shown = () => within(dialog).getByRole('img').getAttribute('src');
      expect(shown()).toBe(`/api/v1/media/${mediaId(3)}/full`);
      // Named as the text names it.
      expect(within(dialog).getByRole('img').getAttribute('alt')).toBe('The new office');
      const next = () => fireEvent.keyDown(dialog, {key: 'ArrowRight'});
      next();
      expect(shown()).toBe(`/api/v1/media/${mediaId(1)}/full`);
      next();
      expect(shown()).toBe(`/api/v1/media/${mediaId(2)}/full`);
      next();
      expect(shown()).toBe(`/api/v1/media/${mediaId(4)}/full`);
    });

    it('opens a grid image after the placed ones', async () => {
      renderComponent(<PostCard post={postFixture(1, {body, attachments})} />);

      fireEvent.click(screen.getByRole('button', {name: 'Grid two'}));
      const dialog = await screen.findByRole('dialog', {name: 'Image viewer'});
      expect(within(dialog).getByRole('status').textContent).toContain('3 of 4');
    });

    it('shows a block that places no image of the post as its alt text, and a file stays a file', () => {
      const stray = [
        `![An image from elsewhere](attachment:${mediaId(77)})`,
        '',
        `![The agenda](attachment:${mediaId(9)})`
      ].join('\n');
      renderComponent(<PostCard post={postFixture(1, {body: stray, attachments})} />);

      const article = screen.getByRole('article');
      expect(within(article).getByText('An image from elsewhere').tagName).toBe('P');
      expect(within(article).getByText('The agenda').tagName).toBe('P');
      expect(within(article).getByRole('group', {name: '4 images'})).toBeDefined();
    });

    it('places an image once, at its first place', () => {
      const twice = [`![First](attachment:${mediaId(1)})`, '', `![Again](attachment:${mediaId(1)})`].join(
        '\n'
      );
      renderComponent(<PostCard post={postFixture(1, {body: twice, attachments})} />);

      expect(screen.getByRole('button', {name: 'First'})).toBeDefined();
      expect(screen.getByText('Again').tagName).toBe('P');
    });
  });
});
