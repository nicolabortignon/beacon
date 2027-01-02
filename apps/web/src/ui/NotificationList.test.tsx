import {initialsHueFor} from '@beacon/tokens';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {screen, within} from '@testing-library/react';
import {RouterProvider} from 'react-aria-components';
import {describe, expect, it, vi} from 'vitest';
import {postHref} from '../lib/links';
import {renderComponent} from '../test/renderComponent';
import {measure} from './layout' with {type: 'macro'};
import {type NotificationItem, NotificationList} from './NotificationList';

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const mention: NotificationItem = {
  id: 'n1',
  actorName: 'Ada Lovelace',
  action: 'mentioned you in',
  target: 'Design',
  excerpt: 'Could you look over the launch plan before Friday?',
  createdAt: minutesAgo(5),
  isUnread: true,
  href: postHref('p1')
};

const reply: NotificationItem = {
  id: 'n2',
  actorName: 'Theo Mensah',
  action: 'replied to your post in',
  target: 'Engineering',
  createdAt: minutesAgo(3 * 60),
  isUnread: false,
  href: postHref('p2')
};

const announcement: NotificationItem = {
  id: 'n3',
  actorName: 'Maya Lindqvist',
  action: 'posted an announcement',
  createdAt: minutesAgo(2 * 24 * 60),
  isUnread: false,
  href: postHref('p3')
};

function renderList(items: NotificationItem[], navigate = vi.fn(), onAction = vi.fn()) {
  const result = renderComponent(
    <RouterProvider navigate={navigate}>
      <button type="button">Before</button>
      <NotificationList items={items} onAction={onAction} />
      <button type="button">After</button>
    </RouterProvider>
  );
  return {...result, navigate, onAction};
}

const list = () => screen.getByRole('grid', {name: 'Notifications'});
const rows = () => within(list()).getAllByRole('row');

// The atomic class of the readable measure (`measure()` in ui/layout.ts, 66ch), leaving out the
// style's marker class.
const MEASURE = style({...measure()})
  .split(/\s+/)
  .find(name => name !== '' && !name.startsWith('-macro'))!;

describe('NotificationList', () => {
  it('is a list named "Notifications", with one row per notification', () => {
    renderList([mention, reply, announcement]);

    expect(rows()).toHaveLength(3);
  });

  it('names each row with what happened and when, starting with "Unread" when it is', () => {
    renderList([mention, reply, announcement]);

    expect(rows().map(row => row.getAttribute('aria-label'))).toEqual([
      'Unread, Ada Lovelace mentioned you in Design, 5 minutes ago. ' +
        'Could you look over the launch plan before Friday?',
      'Theo Mensah replied to your post in Engineering, 3 hours ago',
      'Maya Lindqvist posted an announcement, 2 days ago'
    ]);
    expect(screen.getByRole('row', {name: /^Unread, Ada Lovelace/})).toBe(rows()[0]);
  });

  it('sets the actor’s initials in their own colour, and grey without their ID', () => {
    const actorId = '0190a5d2-0000-7000-8000-000000000001';
    renderList([{...mention, actorId}, reply]);
    const circleIn = (row: HTMLElement) => row.querySelector('[aria-hidden="true"]');

    expect(circleIn(rows()[0]!)?.textContent).toBe('AL');
    expect(circleIn(rows()[0]!)?.getAttribute('data-hue')).toBe(initialsHueFor(actorId));
    expect(circleIn(rows()[1]!)?.textContent).toBe('TM');
    expect(circleIn(rows()[1]!)?.hasAttribute('data-hue')).toBe(false);
  });

  it('keeps the excerpt to a readable line length on wide pages', () => {
    renderList([mention]);
    const excerpt = within(rows()[0]!).getByText(mention.excerpt!);

    expect(excerpt.className.split(/\s+/)).toContain(MEASURE);
  });

  it('shows the actor and the target in bold, the excerpt and the time', () => {
    renderList([mention]);
    const row = rows()[0]!;

    expect([...row.querySelectorAll('strong')].map(strong => strong.textContent)).toEqual([
      'Ada Lovelace',
      'Design'
    ]);
    expect(within(row).getByText(/mentioned you in/).textContent).toBe(
      'Ada Lovelace mentioned you in Design'
    );
    expect(within(row).getByText(mention.excerpt!)).toBeDefined();
    const time = row.querySelector('time');
    expect(time?.getAttribute('dateTime')).toBe(mention.createdAt);
    expect(time?.textContent).toBe('5 minutes ago');
  });

  it('marks unread rows with a dot that screen readers skip, and read rows with none', () => {
    renderList([mention, reply]);
    const [unread, read] = rows();

    expect(unread!.querySelector('[role="img"]')?.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(within(unread!).queryByRole('img')).toBeNull();
    expect(read!.querySelector('[role="img"]')).toBeNull();
  });

  it('shows the initials of who did it, hidden from screen readers', () => {
    renderList([mention]);

    const initials = within(rows()[0]!).getByText('AL');
    expect(initials.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it('shows the photo of who did it, when they have one', () => {
    const actorPhoto = {thumb: '/api/v1/media/ada/thumb', large: '/api/v1/media/ada/large'};
    renderList([{...mention, actorPhoto}, reply]);

    const image = rows()[0]!.querySelector('img');
    expect(image?.getAttribute('src')).toBe(actorPhoto.thumb);
    expect(image?.getAttribute('alt')).toBe('');
    expect(image?.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(rows()[1]!.querySelector('img')).toBeNull();
  });

  it('is one tab stop: arrow keys move between rows and Enter opens one', async () => {
    const {user, navigate} = renderList([mention, reply, announcement]);

    await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(rows()[0]);

    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(rows()[1]);

    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', {name: 'After'}));

    await user.tab({shift: true});
    expect(document.activeElement).toBe(rows()[1]);

    await user.keyboard('{Enter}');
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate.mock.calls[0]?.[0]).toBe('/posts/p2');
  });

  it('opens a notification when it is clicked', async () => {
    const {user, navigate} = renderList([mention, reply]);

    await user.click(within(rows()[0]!).getByText(mention.excerpt!));

    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate.mock.calls[0]?.[0]).toBe('/posts/p1');
  });

  it('tells the page which notification was opened, by click or keyboard', async () => {
    const {user, onAction} = renderList([mention, reply]);

    await user.click(within(rows()[0]!).getByText(mention.excerpt!));
    expect(onAction).toHaveBeenLastCalledWith(mention.id);

    await user.keyboard('{ArrowDown}{Enter}');
    expect(onAction).toHaveBeenLastCalledWith(reply.id);
    expect(onAction).toHaveBeenCalledTimes(2);
  });

  it('has nothing to select', () => {
    renderList([mention]);

    expect(list().getAttribute('aria-multiselectable')).toBeNull();
    expect(rows()[0]!.getAttribute('aria-selected')).toBeNull();
    expect(within(list()).queryByRole('checkbox')).toBeNull();
  });

  it('says so when there are no notifications', () => {
    renderList([]);

    expect(within(list()).getByText('You’re all caught up')).toBeDefined();
  });

  it('takes another name', () => {
    renderComponent(<NotificationList aria-label="Latest notifications" items={[mention]} />);

    expect(screen.getByRole('grid', {name: 'Latest notifications'})).toBeDefined();
  });

  it('shows a spinner in place of the list while it loads', () => {
    renderComponent(<NotificationList items={[]} loadingState="loading" />);

    expect(screen.getByRole('progressbar', {name: 'Loading…'})).toBeDefined();
    expect(screen.queryByText('You’re all caught up')).toBeNull();
  });
});
