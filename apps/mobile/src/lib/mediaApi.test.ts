import type { Attachment, LinkPreview } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { parseAttachment, parseAttachmentKind, parseLinkPreview, parseMediaUrls, serverPath } from './mediaApi';

const photo: Attachment = {
  id: 'm-1',
  kind: 'image',
  name: 'team.jpg',
  contentType: 'image/jpeg',
  size: 482_113,
  width: 1600,
  height: 1200,
  animated: false,
  placeholder: '1QcSHQRnh493V4dIh4eXh1h4kJUI',
  altText: 'The team at the offsite',
  urls: { full: '/api/v1/media/m-1/full', large: '/api/v1/media/m-1/large', thumb: '/api/v1/media/m-1/thumb' },
};

const file: Attachment = {
  id: 'm-2',
  kind: 'file',
  name: 'budget.pdf',
  contentType: 'application/pdf',
  size: 90_210,
  width: null,
  height: null,
  animated: false,
  placeholder: null,
  altText: '',
  urls: { full: '/api/v1/media/m-2/full', large: null, thumb: null },
};

const preview: LinkPreview = {
  url: 'https://example.com/launch',
  title: 'We launched',
  description: 'All about it',
  siteName: 'Example',
  image: { url: '/api/v1/media/m-3/large', width: 1200, height: 630, placeholder: null },
};

describe('attachments', () => {
  it('reads images and files exactly as the contract describes them', () => {
    expect(parseAttachment(photo)).toEqual(photo);
    expect(parseAttachment(file)).toEqual(file);
    expect(parseAttachment({ ...photo, animated: true })?.animated).toBe(true);
  });

  it('reads a kind from a newer server as a file, which is only ever downloaded', () => {
    expect(parseAttachmentKind('video')).toBe('file');
    expect(parseAttachment({ ...photo, kind: 'video' })?.kind).toBe('file');
    expect(parseAttachment({ ...photo, animated: 'yes' })?.animated).toBe(false);
  });

  it('rejects attachments without the fields screens rely on', () => {
    for (const malformed of [
      null,
      { ...photo, id: 1 },
      { ...photo, name: null },
      { ...photo, contentType: undefined },
      { ...photo, size: -1 },
      { ...photo, size: '482113' },
      { ...photo, width: 1.5 },
      { ...photo, height: '1200' },
      { ...photo, placeholder: 42 },
      { ...photo, altText: null },
      { ...photo, urls: null },
      { ...photo, urls: { large: '/api/v1/media/m-1/large', thumb: null } },
    ]) {
      expect(parseAttachment(malformed), JSON.stringify(malformed)).toBeUndefined();
    }
  });
});

describe('media paths', () => {
  it('accepts paths on the server', () => {
    expect(serverPath('/api/v1/media/m-1/large')).toBe('/api/v1/media/m-1/large');
    expect(parseMediaUrls(photo.urls)).toEqual(photo.urls);
  });

  it('refuses anything that could send the session token to another host', () => {
    for (const elsewhere of [
      'https://elsewhere.example/steal',
      '//elsewhere.example/steal',
      '/\\elsewhere.example/steal',
      '/\t/elsewhere.example/steal',
      '/\n/elsewhere.example/steal',
      'api/v1/media/m-1/full',
      '',
      7,
      null,
    ]) {
      expect(serverPath(elsewhere), JSON.stringify(elsewhere)).toBeUndefined();
    }
    expect(parseMediaUrls({ ...photo.urls, thumb: '//elsewhere.example/t' })).toBeUndefined();
    expect(parseAttachment({ ...photo, urls: { ...photo.urls, full: 'https://elsewhere.example/f' } })).toBeUndefined();
  });
});

describe('link previews', () => {
  it('reads a preview exactly as the contract describes it, with or without text and an image', () => {
    expect(parseLinkPreview(preview)).toEqual(preview);
    const bare: LinkPreview = { url: 'http://example.com/', title: null, description: null, siteName: null, image: null };
    expect(parseLinkPreview(bare)).toEqual(bare);
  });

  it('rejects previews that open anything but a web address, or carry an image from elsewhere', () => {
    for (const malformed of [
      null,
      { ...preview, url: 'javascript:alert(1)' },
      { ...preview, url: 'mailto:someone@example.com' },
      { ...preview, url: '/api/v1/posts' },
      { ...preview, url: 'https://example.com/a b' },
      { ...preview, title: 5 },
      { ...preview, description: {} },
      { ...preview, siteName: [] },
      { ...preview, image: { ...preview.image, url: 'https://elsewhere.example/i.png' } },
      { ...preview, image: { ...preview.image, width: -1 } },
      { ...preview, image: 'https://example.com/i.png' },
    ]) {
      expect(parseLinkPreview(malformed), JSON.stringify(malformed)).toBeUndefined();
    }
  });
});
