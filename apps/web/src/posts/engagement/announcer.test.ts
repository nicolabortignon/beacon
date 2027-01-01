import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {lastAnnouncement} from '../../test/announcements';
import {announce} from './announcer';

const region = () => document.querySelector<HTMLElement>('[data-announcer="engagement"]');

describe('announce', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // Each case starts with no region, as the page does.
    region()?.remove();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('speaks through a polite region that stays heard while a dialog is open', () => {
    announce('Comment posted.');

    expect(region()?.getAttribute('aria-live')).toBe('polite');
    // React Aria leaves regions marked this way visible when a modal hides the rest.
    expect(region()?.dataset.liveAnnouncer).toBe('true');
  });

  it('gives a new region a moment before its first message, which Safari would miss', () => {
    announce('Comment posted.');

    vi.advanceTimersByTime(149);
    expect(lastAnnouncement()).toBe('');
    vi.advanceTimersByTime(1);
    expect(lastAnnouncement()).toBe('Comment posted.');
  });

  it('says the same message twice when it happens twice', () => {
    announce('Vote saved.');
    vi.advanceTimersByTime(150);
    expect(lastAnnouncement()).toBe('Vote saved.');

    announce('Vote saved.');

    expect(lastAnnouncement()).toBe('');
    vi.advanceTimersByTime(50);
    expect(lastAnnouncement()).toBe('Vote saved.');
  });
});
