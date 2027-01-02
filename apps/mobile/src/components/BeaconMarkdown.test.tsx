// @vitest-environment jsdom
// The post body renderer's image blocks (Mirfak): the post card draws them through `renderImage`,
// where they stand, in quotes and list items too; anything else (comments, chat) shows their alt
// text as a paragraph, as such a post always showed, and nothing for an image without one.

import { parseBeaconMarkdown, type ImageBlock } from '@beacon/core';
import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BeaconMarkdown, ImageAltText } from './BeaconMarkdown';

vi.mock('react-native', async () => (await import('../test/nativeStubs')).reactNative);
vi.mock('@beacon/ui-native', async () => (await import('../test/nativeStubs')).uiNative);

afterEach(cleanup);

const OFFICE = '0190a3c4-5e6f-7a8b-9c0d-1e2f3a4b5c6d';
const DESK = '0190a3c4-5e6f-7a8b-9c0d-1e2f3a4b5c6e';

const ignore = () => undefined;

function draw(source: string, renderImage?: (block: ImageBlock, key: number) => ReactNode) {
  return render(<BeaconMarkdown blocks={parseBeaconMarkdown(source)} onPressLink={ignore} onPressMention={ignore} onPressHashtag={ignore} renderImage={renderImage} />);
}

/** What the body shows, in reading order: each paragraph's text, and `[image: alt]` for each drawn image. */
function shown(container: HTMLElement): string[] {
  return [...container.querySelectorAll('[data-native="View"] > [data-native="Text"], img')].map((node) =>
    node instanceof HTMLImageElement ? `[image: ${node.alt}]` : (node.textContent ?? ''),
  );
}

const placeholder = (block: ImageBlock, key: number) => <img key={key} alt={block.alt} data-id={block.attachmentId} />;

describe('BeaconMarkdown with renderImage', () => {
  it('draws each image block where it stands, splitting the paragraph around it', () => {
    const renderImage = vi.fn(placeholder);
    const { container } = draw(`Look at this:\n![The new office](attachment:${OFFICE.toUpperCase()})\nMore text`, renderImage);
    expect(renderImage).toHaveBeenCalledOnce();
    expect(renderImage.mock.calls[0]![0]).toEqual({ type: 'image', attachmentId: OFFICE, alt: 'The new office' });
    expect(shown(container)).toEqual(['Look at this:', '[image: The new office]', 'More text']);
  });

  it('draws image blocks in quotes and list items too', () => {
    const { container } = draw(`> ![Quoted](attachment:${OFFICE})\n\n- First\n- ![Listed](attachment:${DESK})`, placeholder);
    expect([...container.querySelectorAll('img')].map((image) => image.dataset['id'])).toEqual([OFFICE, DESK]);
    expect(container.textContent).not.toContain('Quoted');
    expect(container.textContent).not.toContain('Listed');
  });

  it('leaves an attachment image with text beside it as its alt text, not an image block', () => {
    const renderImage = vi.fn(placeholder);
    const { container } = draw(`See ![the office](attachment:${OFFICE}) here`, renderImage);
    expect(renderImage).not.toHaveBeenCalled();
    expect(shown(container)).toEqual(['See the office here']);
  });
});

describe('BeaconMarkdown without renderImage (comments, chat)', () => {
  it('shows an image block as its alt text in a paragraph of its own, in a quote too', () => {
    const { container } = draw(`Before\n![The new office](attachment:${OFFICE})\nAfter\n\n> ![Quoted](attachment:${DESK})`);
    expect(container.querySelector('img')).toBeNull();
    expect(shown(container)).toEqual(['Before', 'The new office', 'After', 'Quoted']);
  });

  it('shows nothing for an image block without alt text', () => {
    const { container } = draw(`Before\n![](attachment:${OFFICE})\nAfter`);
    expect(shown(container)).toEqual(['Before', 'After']);
  });
});

describe('ImageAltText', () => {
  it('is the fallback a caller’s renderImage uses for an image it doesn’t draw', () => {
    const { container, rerender } = render(<ImageAltText block={{ type: 'image', attachmentId: OFFICE, alt: 'The new office' }} />);
    expect(container.textContent).toBe('The new office');
    rerender(<ImageAltText block={{ type: 'image', attachmentId: OFFICE, alt: '' }} />);
    expect(container.innerHTML).toBe('');
  });
});
