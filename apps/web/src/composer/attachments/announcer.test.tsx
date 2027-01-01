import {act, render} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {LiveRegion} from './announcer';

const region = () => document.querySelector<HTMLElement>('[data-live-region="attachments"]');

describe('LiveRegion', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('speaks politely, and stays heard while a dialog is open', () => {
    render(<LiveRegion message="" />);

    expect(region()?.getAttribute('aria-live')).toBe('polite');
    // React Aria leaves regions marked this way visible when a modal hides the rest.
    expect(region()?.dataset.liveAnnouncer).toBe('true');
  });

  it('gives itself a moment before its first message, which Safari would miss', () => {
    const {rerender} = render(<LiveRegion message="" />);
    rerender(<LiveRegion message="Uploading beach.jpg." />);

    act(() => vi.advanceTimersByTime(149));
    expect(region()?.textContent).toBe('');
    act(() => vi.advanceTimersByTime(1));
    expect(region()?.textContent).toBe('Uploading beach.jpg.');

    // From then on, each message is there at once.
    rerender(<LiveRegion message="beach.jpg uploaded." />);
    expect(region()?.textContent).toBe('beach.jpg uploaded.');
  });
});
