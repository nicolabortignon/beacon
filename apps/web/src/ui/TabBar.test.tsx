import ChatIcon from '@react-spectrum/s2/icons/Chat';
import HomeIcon from '@react-spectrum/s2/icons/Home';
import {screen, within} from '@testing-library/react';
import {RouterProvider} from 'react-aria-components';
import {describe, expect, it, vi} from 'vitest';
import {renderComponent} from '../test/renderComponent';
import {TabBar} from './TabBar';

const ITEMS = [
  {id: 'home', href: '/', label: 'Home', icon: <HomeIcon />},
  {id: 'chat', href: '/chat', label: 'Chat', icon: <ChatIcon />}
] as const;

function renderTabBar(selectedId: string | null) {
  const navigate = vi.fn();
  const result = renderComponent(
    <RouterProvider navigate={navigate}>
      <TabBar aria-label="Main" items={ITEMS} selectedId={selectedId} />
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
});
