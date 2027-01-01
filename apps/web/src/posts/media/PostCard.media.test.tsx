import {screen, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {postFixture} from '../../test/fixtures';
import {fileFixture, imagesFixture, linkPreviewFixture} from '../../test/mediaFixtures';
import {renderComponent} from '../../test/renderComponent';
import {PostCard} from '../PostCard';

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
});
