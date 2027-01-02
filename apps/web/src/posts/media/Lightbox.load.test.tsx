import {screen, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {imagesFixture} from '../../test/mediaFixtures';
import {renderComponent} from '../../test/renderComponent';
import {lightboxChunk} from './loadLightbox';
import {PostMedia} from './PostMedia';

// In a file of its own: the lightbox's chunk is loaded once per page, so it starts unloaded here.
// Its module is prepared before the test, though, without going through loadLightbox: preparing it
// the first time could outlast the one-second wait for the viewer on a busy machine.
await import('./Lightbox');

const FAILED =
  'The image viewer couldn’t load. Check your connection, then try again. If it keeps ' +
  'happening, reload the page.';

describe('PostMedia: loading the lightbox', () => {
  it('says so when the viewer can’t load, keeps the page, and loads it when asked again', async () => {
    // As when offline, or when a release has replaced the chunk this page knew.
    const load = vi
      .spyOn(lightboxChunk, 'load')
      .mockRejectedValue(new TypeError('Failed to fetch dynamically imported module'));
    const {user} = renderComponent(<PostMedia attachments={imagesFixture(2)} />);
    const first = screen.getByRole('button', {name: 'Image 1 of 2'});

    // Reaching for an image starts loading the viewer.
    await user.hover(first);
    expect(load).toHaveBeenCalledOnce();

    await user.click(first);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(FAILED);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', {name: 'Image 1 of 2'})).toBeDefined();

    // Failures aren't kept: once the chunk can be fetched, the viewer opens.
    load.mockRestore();
    await user.click(screen.getByRole('button', {name: 'Image 2 of 2'}));

    const dialog = await screen.findByRole('dialog', {name: 'Image viewer'});
    expect(within(dialog).getByRole('status').textContent).toBe('Image 2 of 2');
    expect(screen.queryByText(FAILED)).toBeNull();
  });
});
