import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {announce} from './announce';

const regions = () => document.querySelectorAll<HTMLElement>('[data-announcer="beacon"]');
const said = () => regions()[0]?.textContent;

describe('announce', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // Each case starts with no region, as the page does.
    for (const region of regions()) region.remove();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('speaks through one polite, visually hidden region at the end of the page', () => {
    announce('Comment posted.');

    const [region] = regions();
    expect(region?.getAttribute('aria-live')).toBe('polite');
    expect(region?.getAttribute('aria-atomic')).toBe('true');
    expect(region?.parentElement).toBe(document.body);
    expect(region?.style.position).toBe('absolute');
    expect(region?.style.width).toBe('1px');
  });

  it('stays heard while a dialog hides the rest of the page', () => {
    announce('Comment posted.');

    // React Aria leaves regions marked this way visible to screen readers when a modal opens.
    expect(regions()[0]?.dataset.liveAnnouncer).toBe('true');
  });

  it('gives a new region a moment before its first message, which Safari would miss', () => {
    announce('Comment posted.');

    vi.advanceTimersByTime(149);
    expect(said()).toBe('');
    vi.advanceTimersByTime(1);
    expect(said()).toBe('Comment posted.');
  });

  it('says the same message twice when it happens twice', () => {
    announce('Vote saved.');
    vi.advanceTimersByTime(150);
    expect(said()).toBe('Vote saved.');

    announce('Vote saved.');

    expect(said()).toBe('');
    vi.advanceTimersByTime(50);
    expect(said()).toBe('Vote saved.');
  });

  it('says only the latest of messages that come at once', () => {
    announce('Uploading beach.jpg.');
    announce('beach.jpg uploaded.');
    vi.advanceTimersByTime(150);

    expect(said()).toBe('beach.jpg uploaded.');
  });

  it('keeps using one region for every message', () => {
    announce('Comment posted.');
    vi.advanceTimersByTime(150);
    announce('Vote saved.');
    vi.advanceTimersByTime(50);

    expect(regions()).toHaveLength(1);
  });

  it('makes a new region if the page lost its old one', () => {
    announce('Comment posted.');
    vi.advanceTimersByTime(150);
    regions()[0]?.remove();

    announce('Vote saved.');
    vi.advanceTimersByTime(150);

    expect(regions()).toHaveLength(1);
    expect(said()).toBe('Vote saved.');
  });
});
