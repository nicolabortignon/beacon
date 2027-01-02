// @vitest-environment jsdom
// A chat message's images: the posts' grid, kept in memory only, with the message's label before the
// first image, opening a viewer the message holds (as a post card holds its own), also memory-only.
// The viewer's and the file rows' drawing are stand-ins here.

import type { Attachment } from '@beacon/core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachmentFixture } from '../../test/fixtures';
import { ChatAttachments } from './ChatAttachments';

vi.mock('react-native', async () => (await import('../../test/nativeStubs')).reactNative);
vi.mock('@beacon/ui-native', async () => ({ ...(await import('../../test/nativeStubs')).uiNative, BUBBLE_MAX_WIDTH_RATIO: 0.8 }));
vi.mock('expo-image', () => ({
  Image: ({ source, cachePolicy }: { source: { uri: string }; cachePolicy?: string }) => <img alt="" data-src={source.uri} data-cache={cachePolicy} />,
}));
vi.mock('@/components/media/hooks', () => ({ useMediaSource: (path: string | null) => (path === null ? null : { uri: path, headers: {} }), useReduceMotion: () => false }));
vi.mock('@/components/media/MediaIcon', () => ({ MediaIcon: () => null }));
vi.mock('@/components/media/FileAttachmentRow', () => ({
  FileAttachmentRow: ({ file, focusRef }: { file: Attachment; focusRef?: (node: HTMLElement | null) => void }) => (
    <div data-native="FileAttachmentRow" ref={focusRef}>
      {file.name}
    </div>
  ),
}));
// The viewer: which images it pages through, which one it opened on, and whether it's memory-only.
vi.mock('@/components/media/MediaViewer', () => ({
  MediaViewer: ({ images, initialIndex, memoryOnly, onClose }: { images: readonly Attachment[]; initialIndex: number; memoryOnly?: boolean; onClose: () => void }) => (
    <div data-native="MediaViewer" data-images={images.map((image) => image.id).join(' ')} data-index={initialIndex} data-memory-only={String(memoryOnly ?? false)}>
      <button type="button" onClick={onClose}>
        Close
      </button>
    </div>
  ),
}));

afterEach(cleanup);

const A = '0190a3c4-5e6f-7a8b-9c0d-00000000000a';
const B = '0190a3c4-5e6f-7a8b-9c0d-00000000000b';
const F = '0190a3c4-5e6f-7a8b-9c0d-00000000000f';

const notes = attachmentFixture(F, { kind: 'file', name: 'notes.pdf', contentType: 'application/pdf', width: null, height: null, urls: { full: `/api/v1/media/${F}/full`, large: null, thumb: null } });
const viewer = () => document.querySelector<HTMLElement>('[data-native="MediaViewer"]');

describe('ChatAttachments', () => {
  it('keeps the grid’s images in memory only, the message’s label before the first', () => {
    render(<ChatAttachments attachments={[attachmentFixture(A), notes, attachmentFixture(B)]} label="Ada Lovelace, 09:00" isOwn={false} />);
    const buttons = [...document.querySelectorAll<HTMLElement>('[data-role="imagebutton"]')];
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(['Ada Lovelace, 09:00. Image 1 of 2', 'Image 2 of 2']);
    const pictures = [...document.querySelectorAll('img')];
    expect(pictures).toHaveLength(2);
    expect(pictures.every((picture) => picture.dataset['cache'] === 'memory')).toBe(true);
    expect(screen.getByText('notes.pdf')).toBeTruthy();
  });

  it('gives the thread the first image as the message’s element for focus, when it stands for the message', () => {
    const focusRef = vi.fn();
    render(<ChatAttachments attachments={[attachmentFixture(A), notes, attachmentFixture(B)]} label="Ada Lovelace, 09:00" isOwn={false} focusRef={focusRef} />);
    const focused = focusRef.mock.calls.map(([node]) => (node as HTMLElement).getAttribute('aria-label') ?? (node as HTMLElement).textContent);
    expect(focused).toEqual(['Ada Lovelace, 09:00. Image 1 of 2']);
  });

  it('gives the first file when there are no images', () => {
    const focusRef = vi.fn();
    const more = attachmentFixture(B, { kind: 'file', name: 'more.pdf', contentType: 'application/pdf', width: null, height: null, urls: { full: `/api/v1/media/${B}/full`, large: null, thumb: null } });
    render(<ChatAttachments attachments={[notes, more]} label="Ada Lovelace, 09:00" isOwn={false} focusRef={focusRef} />);
    expect(focusRef.mock.calls.map(([node]) => (node as HTMLElement).textContent)).toEqual(['notes.pdf']);
  });

  it('opens its own memory-only viewer on the image pressed, and closes it', () => {
    render(<ChatAttachments attachments={[attachmentFixture(A), attachmentFixture(B)]} label={null} isOwn />);
    expect(viewer()).toBeNull();
    fireEvent.click(screen.getByLabelText('Image 2 of 2'));
    expect(viewer()?.dataset['images']).toBe(`${A} ${B}`);
    expect(viewer()?.dataset['index']).toBe('1');
    expect(viewer()?.dataset['memoryOnly']).toBe('true');
    fireEvent.click(screen.getByText('Close'));
    expect(viewer()).toBeNull();
  });
});
