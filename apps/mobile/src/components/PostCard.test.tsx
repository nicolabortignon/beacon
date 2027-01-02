// @vitest-environment jsdom
// A post card's images (Mirfak): those the body places show where it places them, the grid gets the
// rest, and one viewer pages through the placed images in body order, then the grid's. A post
// without image blocks shows every image in the grid, as before. The card's other parts (the menu,
// the author's avatar, the poll, the engagement footer, the grid's and viewer's drawing) are
// stand-ins here.

import { type Attachment, type Post } from '@beacon/core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachmentFixture, postPlaceholders, postViewer } from '../test/fixtures';
import { PostCard } from './PostCard';

vi.mock('react-native', async () => (await import('../test/nativeStubs')).reactNative);
vi.mock('@beacon/ui-native', async () => (await import('../test/nativeStubs')).uiNative);
vi.mock('expo-router', () => ({ useRouter: () => ({ push: () => undefined }) }));
vi.mock('expo-image', () => ({ Image: ({ source }: { source: { uri: string } }) => <img alt="" data-src={source.uri} /> }));
vi.mock('@/lib/session', () => ({ useApi: () => ({}), useSession: () => ({ user: null }) }));
vi.mock('@/components/ActionSheetHost', () => ({ useActionSheet: () => () => undefined }));
vi.mock('@/components/moderation/ReportSheet', () => ({ useReportSheet: () => () => undefined }));
vi.mock('@/components/engagement/PollView', () => ({ PollView: () => null }));
vi.mock('@/components/engagement/PostEngagement', () => ({ PostEngagement: () => null }));
vi.mock('@/components/Icon', () => ({ Icon: () => null }));
vi.mock('@/components/PersonAvatar', () => ({ PersonAvatar: () => null }));
vi.mock('@/components/media/MediaIcon', () => ({ MediaIcon: () => null }));
vi.mock('@/components/media/hooks', () => ({ useMediaSource: (path: string | null) => (path === null ? null : { uri: path, headers: {} }), useReduceMotion: () => false }));
vi.mock('@/components/media/FileAttachmentRow', () => ({ FileAttachmentRow: ({ file }: { file: Attachment }) => <div data-native="FileAttachmentRow">{file.name}</div> }));
vi.mock('@/components/media/LinkPreviewCard', () => ({ LinkPreviewCard: () => null }));
// The grid: a button for each image it's given, which opens the viewer on it.
vi.mock('@/components/media/AttachmentGrid', () => ({
  AttachmentGrid: ({ images, onOpen }: { images: readonly Attachment[]; onOpen: (index: number) => void }) => (
    <div data-native="AttachmentGrid">
      {images.map((image, index) => (
        <button key={image.id} type="button" aria-label={`Grid image ${image.id}`} onClick={() => onOpen(index)} />
      ))}
    </div>
  ),
}));
// The viewer: which images it pages through, and which one it opened on.
vi.mock('@/components/media/MediaViewer', () => ({
  MediaViewer: ({ images, initialIndex, onClose }: { images: readonly Attachment[]; initialIndex: number; onClose: () => void }) => (
    <div data-native="MediaViewer" data-images={images.map((image) => image.id).join(' ')} data-index={initialIndex}>
      <button type="button" onClick={onClose}>
        Close
      </button>
    </div>
  ),
}));

afterEach(cleanup);

const A = '0190a3c4-5e6f-7a8b-9c0d-00000000000a';
const B = '0190a3c4-5e6f-7a8b-9c0d-00000000000b';
const C = '0190a3c4-5e6f-7a8b-9c0d-00000000000c';
const F = '0190a3c4-5e6f-7a8b-9c0d-00000000000f';

const notes = attachmentFixture(F, { kind: 'file', name: 'notes.pdf', contentType: 'application/pdf', width: null, height: null, urls: { full: `/api/v1/media/${F}/full`, large: null, thumb: null } });

function post(body: string, attachments: Attachment[] = [attachmentFixture(A), attachmentFixture(B), notes, attachmentFixture(C)]): Post {
  return {
    id: '01900000-0000-7000-8000-000000000001',
    group: { id: 'g-1', name: 'Design', privacy: 'open' },
    author: { id: 'u-1', displayName: 'Ada Lovelace', jobTitle: null, department: null, photo: null },
    body,
    createdAt: '2026-12-31T09:00:00Z',
    editedAt: null,
    pinned: false,
    ...postPlaceholders(),
    attachments,
    viewer: postViewer(),
  };
}

function show(body: string, attachments?: Attachment[]) {
  return render(<PostCard post={post(body, attachments)} showGroup={false} now={Date.parse('2026-12-31T10:00:00Z')} onPressMore={() => undefined} />);
}

const gridImages = () => screen.queryAllByLabelText(/^Grid image /).map((button) => button.getAttribute('aria-label')!.replace('Grid image ', ''));
const viewer = () => document.querySelector<HTMLElement>('[data-native="MediaViewer"]');

describe('PostCard with images placed in its text', () => {
  const body = `The new office:\n![Reception](attachment:${C})\nand the kitchen\n\n> ![Kitchen](attachment:${A})`;

  it('shows each placed image where the body places it, and the rest in the grid', () => {
    const { container } = show(body);
    const reception = screen.getByLabelText('Reception');
    const kitchen = screen.getByLabelText('Kitchen');
    expect(reception.dataset['role']).toBe('imagebutton');
    expect(reception.querySelector('img')!.dataset['src']).toBe(`/api/v1/media/${C}/large`);
    // In reading order: the text before it, the image, the text after it, then the quoted image.
    const text = container.textContent!;
    expect(text.indexOf('The new office:')).toBeLessThan(text.indexOf('and the kitchen'));
    expect(reception.compareDocumentPosition(kitchen) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(gridImages()).toEqual([B]);
    expect(screen.getByText('notes.pdf')).toBeTruthy();
  });

  it('opens the viewer on a placed image, paging through the placed images in body order, then the grid’s', () => {
    show(body);
    expect(viewer()).toBeNull();
    fireEvent.click(screen.getByLabelText('Kitchen'));
    expect(viewer()!.dataset['images']).toBe(`${C} ${A} ${B}`);
    expect(viewer()!.dataset['index']).toBe('1');
  });

  it('opens the same viewer on a grid image, after the placed ones', () => {
    show(body);
    fireEvent.click(screen.getByLabelText(`Grid image ${B}`));
    expect(viewer()!.dataset['images']).toBe(`${C} ${A} ${B}`);
    expect(viewer()!.dataset['index']).toBe('2');
    fireEvent.click(screen.getByText('Close'));
    expect(viewer()).toBeNull();
  });

  it('shows the alt text of a block whose attachment isn’t one of the post’s images, and loads nothing for it', () => {
    const { container } = show(`![Old diagram](attachment:0190a3c4-5e6f-7a8b-9c0d-000000000099)\n\n![The notes](attachment:${F})`);
    expect(container.textContent).toContain('Old diagram');
    expect(container.textContent).toContain('The notes');
    expect(screen.queryByLabelText('Old diagram')).toBeNull();
    expect(container.querySelectorAll('img')).toHaveLength(0);
    expect(gridImages()).toEqual([A, B, C]);
  });

  it('places an image once, at its first block: a second shows its alt text', () => {
    const { container } = show(`![First](attachment:${A})\n\n![Again](attachment:${A})`);
    expect(screen.getByLabelText('First').dataset['role']).toBe('imagebutton');
    expect(screen.queryByLabelText('Again')).toBeNull();
    expect(container.textContent).toContain('Again');
    expect(container.querySelectorAll('img')).toHaveLength(1);
  });
});

describe('PostCard without image blocks', () => {
  it('shows every image in the grid and opens the viewer on the one pressed, as before', () => {
    const { container } = show('Photos from the offsite');
    expect(container.querySelectorAll('img')).toHaveLength(0);
    expect(gridImages()).toEqual([A, B, C]);
    fireEvent.click(screen.getByLabelText(`Grid image ${B}`));
    expect(viewer()!.dataset['images']).toBe(`${A} ${B} ${C}`);
    expect(viewer()!.dataset['index']).toBe('1');
  });
});
