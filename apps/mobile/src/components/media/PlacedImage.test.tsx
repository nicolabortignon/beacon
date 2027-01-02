// @vitest-environment jsdom
// An image placed in a post's text: a button named by its alt text, opening the post's viewer, that
// loads the `large` variant with its ThumbHash placeholder, as the grid's single image does.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachmentFixture } from '../../test/fixtures';
import { PlacedImage } from './PlacedImage';

vi.mock('react-native', async () => (await import('../../test/nativeStubs')).reactNative);
vi.mock('@beacon/ui-native', async () => (await import('../../test/nativeStubs')).uiNative);
vi.mock('expo-image', () => ({
  Image: ({ source, placeholder }: { source: { uri: string }; placeholder?: { thumbhash: string } }) => <img alt="" data-src={source.uri} data-placeholder={placeholder?.thumbhash} />,
}));
// The session's media requests: the connected server and its token.
vi.mock('./hooks', () => ({
  useMediaSource: (path: string | null) => (path === null ? null : { uri: `https://beacon.example.com${path}`, headers: { Authorization: 'Bearer t' } }),
  useReduceMotion: () => false,
}));
vi.mock('./MediaIcon', () => ({ MediaIcon: () => null }));

afterEach(cleanup);

const OFFICE = '0190a3c4-5e6f-7a8b-9c0d-1e2f3a4b5c6d';

describe('PlacedImage', () => {
  it('is a button named by its alt text that opens the viewer', () => {
    const onPress = vi.fn();
    render(<PlacedImage image={attachmentFixture(OFFICE)} alt="The new office" viewerCount={3} onPress={onPress} />);
    const button = screen.getByLabelText('The new office');
    expect(button.dataset['role']).toBe('imagebutton');
    expect(button.dataset['hint']).toBe('Opens the images full screen');
    fireEvent.click(button);
    expect(onPress).toHaveBeenCalledOnce();
  });

  it('is named “Image” without alt text, and says when it’s an animated GIF', () => {
    render(<PlacedImage image={attachmentFixture(OFFICE, { animated: true, contentType: 'image/gif' })} alt="" viewerCount={1} onPress={() => undefined} />);
    const button = screen.getByLabelText('Image, animated GIF');
    expect(button.dataset['hint']).toBe('Opens the image full screen');
    expect(button.textContent).toBe('GIF');
  });

  it('is named by the attachment’s description when the post gives no alt text', () => {
    render(<PlacedImage image={attachmentFixture(OFFICE, { altText: 'The lobby' })} alt="" viewerCount={1} onPress={() => undefined} />);
    expect(screen.getByLabelText('The lobby')).toBeDefined();
  });

  it('loads the large variant from the server with its ThumbHash placeholder', () => {
    const { container } = render(<PlacedImage image={attachmentFixture(OFFICE, { placeholder: 'YJqGPQw7sFlslqhFafSE+Q6oJ1h2iHB2Rw' })} alt="The new office" viewerCount={1} onPress={() => undefined} />);
    const image = container.querySelector('img')!;
    expect(image.dataset['src']).toBe(`https://beacon.example.com/api/v1/media/${OFFICE}/large`);
    expect(image.dataset['placeholder']).toBe('YJqGPQw7sFlslqhFafSE+Q6oJ1h2iHB2Rw');
  });

  it('falls back to the full variant when there is no large one', () => {
    const urls = { full: `/api/v1/media/${OFFICE}/full`, large: null, thumb: null };
    const { container } = render(<PlacedImage image={attachmentFixture(OFFICE, { urls })} alt="The new office" viewerCount={1} onPress={() => undefined} />);
    expect(container.querySelector('img')!.dataset['src']).toBe(`https://beacon.example.com/api/v1/media/${OFFICE}/full`);
  });
});
