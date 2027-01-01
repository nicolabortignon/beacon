import ChatIcon from '@react-spectrum/s2/icons/Chat';
import HomeIcon from '@react-spectrum/s2/icons/Home';
import {screen, within} from '@testing-library/react';
import {RouterProvider} from 'react-aria-components';
import {describe, expect, it, vi} from 'vitest';
import {renderComponent} from '../test/renderComponent';
import {TabBar, type TabBarItem} from './TabBar';

const ITEMS = [
  {id: 'home', href: '/', label: 'Home', icon: <HomeIcon />},
  {id: 'chat', href: '/chat', label: 'Chat', icon: <ChatIcon />}
] as const;

function renderTabBar(selectedId: string | null, items: readonly TabBarItem[] = ITEMS) {
  const navigate = vi.fn();
  const result = renderComponent(
    <RouterProvider navigate={navigate}>
      <TabBar aria-label="Main" items={items} selectedId={selectedId} />
    </RouterProvider>
  );
  return {...result, navigate};
}

describe('TabBar', () => {
  it('is a labelled navigation landmark with a link per item, named by its label alone', () => {
    renderTabBar('home');

    const nav = screen.getByRole('navigation', {name: 'Main'});
    const links = within(nav).getAllByRole('link');
    expect(links.map(link => link.textContent)).toEqual(['Home', 'Chat']);
    expect(within(nav).getByRole('link', {name: 'Chat'}).getAttribute('href')).toBe('/chat');
  });

  it('marks only the selected item as the current page', () => {
    renderTabBar('chat');

    expect(screen.getByRole('link', {name: 'Chat'}).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', {name: 'Home'}).getAttribute('aria-current')).toBeNull();
  });

  it('marks nothing as current on a page that belongs to no item', () => {
    renderTabBar(null);

    for (const link of screen.getAllByRole('link')) {
      expect(link.getAttribute('aria-current')).toBeNull();
    }
  });

  it('navigates through the app router when an item is clicked', async () => {
    const {user, navigate} = renderTabBar('home');

    await user.click(screen.getByRole('link', {name: 'Chat'}));

    expect(navigate).toHaveBeenCalledWith('/chat', undefined);
  });

  it('takes its items in order with Tab, and Enter follows the focused one', async () => {
    const {user, navigate} = renderTabBar('home');

    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('link', {name: 'Home'}));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('link', {name: 'Chat'}));
    await user.keyboard('{Enter}');

    expect(navigate).toHaveBeenCalledWith('/chat', undefined);
  });

  describe('unread badge', () => {
    const withBadge = (badge: number) => [ITEMS[0], {...ITEMS[1], badge}];

    it('shows the count on the item and adds it to the link name', () => {
      renderTabBar('home', withBadge(3));

      const chat = screen.getByRole('link', {name: 'Chat, 3 unread'});
      expect(within(chat).getByText('3').closest('[aria-hidden="true"]')).not.toBeNull();
      expect(screen.getByRole('link', {name: 'Home'})).toBeDefined();
    });

    it('shows 99+ at the server’s cap, in the badge and the name alike', () => {
      renderTabBar('home', withBadge(100));

      const chat = screen.getByRole('link', {name: 'Chat, 99+ unread'});
      expect(within(chat).getByText('99+')).toBeDefined();
    });

    it('shows no badge when nothing is unread', () => {
      renderTabBar('home', withBadge(0));

      const chat = screen.getByRole('link', {name: 'Chat'});
      expect(chat.textContent).toBe('Chat');
    });
  });
});
