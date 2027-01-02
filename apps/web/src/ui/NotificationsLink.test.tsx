// The style macro's `css()`, called as a plain function, names the class a macro call would make.
import {css} from '@react-spectrum/s2/style';
import {screen, within} from '@testing-library/react';
import {RouterProvider} from 'react-aria-components';
import {describe, expect, it, vi} from 'vitest';
import {renderComponent} from '../test/renderComponent';
import {hitArea} from './hitArea';
import {NotificationsLink} from './NotificationsLink';

function renderLink(count: number, isCurrent = false) {
  const navigate = vi.fn();
  const result = renderComponent(
    <RouterProvider navigate={navigate}>
      <NotificationsLink count={count} isCurrent={isCurrent} />
    </RouterProvider>
  );
  return {...result, navigate};
}

describe('NotificationsLink', () => {
  it('is a link to the notifications page named "Notifications" when nothing is unread', () => {
    renderLink(0);

    const link = screen.getByRole('link', {name: 'Notifications'});
    expect(link.getAttribute('href')).toBe('/notifications');
    expect(link.textContent).toBe('');
  });

  it('shows the unread count, which its name includes', () => {
    renderLink(5);

    const link = screen.getByRole('link', {name: 'Notifications, 5 unread'});
    expect(within(link).getByText('5').closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it('can be pressed over 44px square on touch screens, past its 32px (40px) bell', () => {
    renderLink(0);

    // ui/hitArea.test.ts
    expect(screen.getByRole('link').className.split(' ')).toContain(css(hitArea(24, 44)));
  });

  it('is marked as the current page on the notifications page only', () => {
    const {unmount} = renderLink(0, true);
    expect(screen.getByRole('link').getAttribute('aria-current')).toBe('page');
    unmount();

    renderLink(0, false);
    expect(screen.getByRole('link').getAttribute('aria-current')).toBeNull();
  });

  it('navigates through the app router with the keyboard', async () => {
    const {user, navigate} = renderLink(2);

    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('link'));
    await user.keyboard('{Enter}');

    expect(navigate).toHaveBeenCalledWith('/notifications', undefined);
  });
});
