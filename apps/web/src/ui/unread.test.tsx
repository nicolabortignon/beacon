import {render, renderHook, screen} from '@testing-library/react';
import type {ReactNode} from 'react';
import {describe, expect, it} from 'vitest';
import {
  UnreadBadge,
  UnreadCountsProvider,
  unreadCount,
  unreadLabel,
  useUnreadCounts
} from './unread';

describe('unreadCount', () => {
  it('keeps positive whole counts', () => {
    expect(unreadCount(1)).toBe(1);
    expect(unreadCount(120)).toBe(120);
  });

  it('treats zero, negative and missing counts as nothing unread', () => {
    expect(unreadCount(0)).toBe(0);
    expect(unreadCount(-3)).toBe(0);
    expect(unreadCount(Number.NaN)).toBe(0);
  });

  it('rounds a fractional count down', () => {
    expect(unreadCount(2.7)).toBe(2);
    expect(unreadCount(0.5)).toBe(0);
  });
});

describe('unreadLabel', () => {
  it('adds the count to the label', () => {
    expect(unreadLabel('Chat', 3)).toBe('Chat, 3 unread');
  });

  it('gives the exact count above 99, where the badge shows 99+', () => {
    expect(unreadLabel('Notifications', 120)).toBe('Notifications, 120 unread');
  });

  it('is just the label when nothing is unread', () => {
    expect(unreadLabel('Chat', 0)).toBe('Chat');
    expect(unreadLabel('Chat', -1)).toBe('Chat');
  });
});

describe('useUnreadCounts', () => {
  it('is zero everywhere without a provider', () => {
    const {result} = renderHook(() => useUnreadCounts());
    expect(result.current).toEqual({chat: 0, notifications: 0});
  });

  it('reads the counts from the nearest provider', () => {
    const wrapper = ({children}: {children: ReactNode}) => (
      <UnreadCountsProvider value={{chat: 2, notifications: 7}}>{children}</UnreadCountsProvider>
    );
    const {result} = renderHook(() => useUnreadCounts(), {wrapper});
    expect(result.current).toEqual({chat: 2, notifications: 7});
  });
});

describe('UnreadBadge', () => {
  it('shows the count, hidden from screen readers (the label carries it)', () => {
    const {container} = render(<UnreadBadge count={3} />);
    expect(container.textContent).toBe('3');
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('shows 99+ above 99', () => {
    const {container} = render(<UnreadBadge count={250} />);
    expect(container.textContent).toBe('99+');
  });

  it('renders nothing when nothing is unread', () => {
    const {container} = render(<UnreadBadge count={0} />);
    expect(container.innerHTML).toBe('');
  });
});
