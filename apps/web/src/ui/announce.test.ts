import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {announce, resetAnnouncer} from './announce';

const regions = () => document.querySelectorAll<HTMLElement>('[data-announcer="beacon"]');
const said = () => regions()[0]?.textContent;

describe('announce', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // Each case starts with no region, as the page does (test/setup.ts resets it too).
    resetAnnouncer();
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

  it('clears a message 7 seconds after saying it, so a later read-through misses it', () => {
    announce('2 files uploaded.');
    vi.advanceTimersByTime(150);
    expect(said()).toBe('2 files uploaded.');

    vi.advanceTimersByTime(6999);
    expect(said()).toBe('2 files uploaded.');
    vi.advanceTimersByTime(1);
    expect(said()).toBe('');
  });

  it('gives a new message its own 7 seconds', () => {
    announce('Comment posted.');
    vi.advanceTimersByTime(150 + 5000);
    announce('Vote saved.');
    vi.advanceTimersByTime(50 + 2000);

    // Past the first message's 7 seconds, the second is still there.
    expect(said()).toBe('Vote saved.');
    vi.advanceTimersByTime(5000);
    expect(said()).toBe('');
  });
});

describe('resetAnnouncer', () => {
  it('removes the region and drops a message not yet said', () => {
    vi.useFakeTimers();
    announce('Comment posted.');

    resetAnnouncer();
    vi.advanceTimersByTime(1000);

    expect(regions()).toHaveLength(0);
    vi.useRealTimers();
  });
});
