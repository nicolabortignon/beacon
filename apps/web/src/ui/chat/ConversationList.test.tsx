import {Provider} from '@react-spectrum/s2';
import {render, screen, within} from '@testing-library/react';
import {RouterProvider} from 'react-aria-components';
import {describe, expect, it, vi} from 'vitest';
import {personHref} from '../../lib/links';
import {renderComponent} from '../../test/renderComponent';
import {type ConversationItem, ConversationList} from './ConversationList';

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const direct: ConversationItem = {
  id: 'c1',
  name: 'Ada Lovelace',
  avatarId: 'ada',
  excerpt: 'See you at 3',
  lastActivityAt: minutesAgo(5),
  unreadCount: 3,
  href: personHref('c1')
};

const team: ConversationItem = {
  id: 'c2',
  name: 'Design team',
  excerpt: 'Ben: the new icons are in',
  lastActivityAt: minutesAgo(3 * 60),
  unreadCount: 0,
  href: personHref('c2')
};

const busy: ConversationItem = {
  id: 'c3',
  name: 'Launch',
  lastActivityAt: minutesAgo(2 * 24 * 60),
  unreadCount: 100,
  href: personHref('c3')
};

// A group of 20: the reader, and 19 others, of whom the server lists the first 5.
const allHands: ConversationItem = {
  id: 'c4',
  name: 'All hands',
  members: [
    {id: 'priya', name: 'Priya Raman', photo: null},
    {id: 'theo', name: 'Theo Mensah', photo: null},
    {id: 'ada', name: 'Ada Lovelace', photo: null},
    {id: 'ben', name: 'Ben Okafor', photo: null},
    {id: 'cy', name: 'Cy Twombly', photo: null}
  ],
  memberCount: 20,
  excerpt: 'Priya Raman: slides are up',
  lastActivityAt: minutesAgo(10),
  unreadCount: 2,
  href: personHref('c4')
};

// A group of 4: the reader and the three others, who all show.
const quartet: ConversationItem = {
  id: 'c7',
  name: 'Priya Raman, Theo Mensah and Ada Lovelace',
  members: [
    {id: 'priya', name: 'Priya Raman', photo: null},
    {id: 'theo', name: 'Theo Mensah', photo: null},
    {id: 'ada', name: 'Ada Lovelace', photo: null}
  ],
  memberCount: 4,
  lastActivityAt: minutesAgo(20),
  unreadCount: 0,
  href: personHref('c7')
};

// A group of 3: the reader and the two others, who both show.
const trio: ConversationItem = {
  id: 'c5',
  name: 'Priya Raman and Theo Mensah',
  members: [
    {id: 'priya', name: 'Priya Raman', photo: null},
    {id: 'theo', name: 'Theo Mensah', photo: null}
  ],
  memberCount: 3,
  lastActivityAt: minutesAgo(30),
  unreadCount: 0,
  href: personHref('c5')
};

function renderList(items: ConversationItem[], onAction = vi.fn(), navigate = vi.fn()) {
  const result = renderComponent(
    <RouterProvider navigate={navigate}>
      <ConversationList items={items} onAction={onAction} />
    </RouterProvider>
  );
  return {...result, onAction, navigate};
}

const list = () => screen.getByRole('grid', {name: 'Conversations'});
const rows = () => within(list()).getAllByRole('row');

describe('ConversationList', () => {
  it('names each row with the conversation, its unread count, when, then the last message', () => {
    renderList([direct, team, busy]);

    expect(rows().map(row => row.getAttribute('aria-label'))).toEqual([
      'Ada Lovelace, 3 unread, 5 minutes ago. See you at 3',
      'Design team, 3 hours ago. Ben: the new icons are in',
      'Launch, 99+ unread, 2 days ago'
    ]);
  });

  it('marks a one-to-one’s other person active with a dot, and says so in the row’s name', () => {
    renderList([{...direct, isActive: true}, team]);
    const [active, group] = rows();

    expect(active!.getAttribute('aria-label')).toBe(
      'Ada Lovelace, active now, 3 unread, 5 minutes ago. See you at 3'
    );
    const dot = active!.querySelector('[data-presence]');
    expect(dot).not.toBeNull();
    expect(dot!.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(group!.querySelector('[data-presence]')).toBeNull();
  });

  it('says who is typing in place of the last message, in the row’s name too', () => {
    renderList([{...direct, typingText: 'Ada Lovelace is typing…'}]);
    const [row] = rows();

    expect(row!.getAttribute('aria-label')).toBe(
      'Ada Lovelace, 3 unread, 5 minutes ago. Ada Lovelace is typing…'
    );
    expect(within(row!).getByText('Ada Lovelace is typing…')).toBeDefined();
    expect(within(row!).queryByText('See you at 3')).toBeNull();
  });

  it('shows the name in bold while unread, the last message and the time', () => {
    renderList([direct, team]);
    const [unread, read] = rows();

    expect(unread!.querySelector('strong')?.textContent).toBe('Ada Lovelace');
    expect(read!.querySelector('strong')).toBeNull();
    expect(within(read!).getByText('Design team')).toBeDefined();
    expect(within(unread!).getByText('See you at 3')).toBeDefined();
    const time = unread!.querySelector('time');
    expect(time?.getAttribute('dateTime')).toBe(direct.lastActivityAt);
    expect(time?.textContent).toBe('5 minutes ago');
  });

  it('shows the unread count in a badge screen readers skip, 99+ from 100', () => {
    renderList([direct, team, busy]);
    const [unread, read, many] = rows();

    const badge = within(unread!).getByText('3');
    expect(badge.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(within(many!).getByText('99+')).toBeDefined();
    expect(within(read!).queryByText('0')).toBeNull();
  });

  it('says a deleted last message was removed, in place of its excerpt, in the row’s name too', () => {
    const removed: ConversationItem = {
      ...team,
      excerpt: undefined,
      lastMessageDeletion: {deletedAt: minutesAgo(1), removedByModerator: true}
    };
    const deleted: ConversationItem = {
      ...direct,
      excerpt: undefined,
      lastMessageDeletion: {deletedAt: minutesAgo(1), removedByModerator: false}
    };
    renderList([deleted, removed]);
    const [byAuthor, byModerator] = rows();

    expect(rows().map(row => row.getAttribute('aria-label'))).toEqual([
      'Ada Lovelace, 3 unread, 5 minutes ago. This message was deleted',
      'Design team, 3 hours ago. Removed by a moderator'
    ]);
    expect(within(byModerator!).getByText('Removed by a moderator')).toBeDefined();
    expect(within(byAuthor!).getByText('This message was deleted')).toBeDefined();
  });

  it('says a group’s size, then that its last message was removed, beside its initials', () => {
    const removed: ConversationItem = {
      ...allHands,
      excerpt: undefined,
      unreadCount: 0,
      lastMessageDeletion: {deletedAt: minutesAgo(1), removedByModerator: true}
    };
    renderList([removed]);
    const [row] = rows();

    expect(row!.getAttribute('aria-label')).toBe(
      'All hands, 20 people, 10 minutes ago. Removed by a moderator'
    );
    expect(within(row!).getByText('Removed by a moderator')).toBeDefined();
    expect(within(row!).getByText('+16')).toBeDefined();
  });

  it('shows the excerpt when the last message isn’t deleted', () => {
    renderList([{...team, lastMessageDeletion: {deletedAt: null, removedByModerator: false}}]);

    expect(within(rows()[0]!).getByText('Ben: the new icons are in')).toBeDefined();
  });

  it('shows initials, coloured for a person, hidden from screen readers', () => {
    renderList([direct, team]);
    const [person, group] = rows();

    const initials = within(person!).getByText('AL');
    expect(initials.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(initials.dataset.hue).toBeDefined();
    expect(within(group!).getByText('DT').dataset.hue).toBeUndefined();
  });

  it('shows a group’s first three members overlapping, with "+N" for the others from its count', () => {
    renderList([allHands, quartet, trio]);
    const [many, four, few] = rows();

    const initials = within(many!).getAllByText(/^[A-Z]$/);
    expect(initials.map(circle => circle.textContent)).toEqual(['P', 'T', 'A']);
    expect(initials.every(circle => circle.dataset.hue !== undefined)).toBe(true);
    // 20 people: the reader, 3 shown, and 16 more, though only 5 are listed.
    expect(within(many!).getByText('+16')).toBeDefined();
    // 4 people: the reader and the three others, who all show.
    expect(within(four!).getAllByText(/^[A-Z]$/).map(circle => circle.textContent)).toEqual([
      'P',
      'T',
      'A'
    ]);
    expect(within(four!).queryByText(/^\+\d+$/)).toBeNull();
    expect(within(few!).getAllByText(/^[A-Z]$/).map(circle => circle.textContent)).toEqual([
      'P',
      'T'
    ]);
    expect(within(few!).queryByText(/^\+\d+$/)).toBeNull();
  });

  it('hides a group’s initials from screen readers, and says its size after its name', () => {
    renderList([allHands]);
    const [row] = rows();

    const group = within(row!).getByText('+16').parentElement!;
    expect(group.getAttribute('aria-hidden')).toBe('true');
    expect(within(group).getByText('P')).toBeDefined();
    expect(row!.getAttribute('aria-label')).toBe(
      'All hands, 20 people, 2 unread, 10 minutes ago. Priya Raman: slides are up'
    );
  });

  it('shows a one-to-one’s two initials as before, and a group with no one listed in grey', () => {
    const empty: ConversationItem = {...trio, id: 'c6', name: 'Old team', members: [], memberCount: 1};
    renderList([direct, empty]);
    const [person, group] = rows();

    expect(within(person!).getByText('AL').dataset.hue).toBeDefined();
    expect(within(person!).queryByText(/^\+\d+$/)).toBeNull();
    expect(within(group!).getByText('OT').dataset.hue).toBeUndefined();
  });

  it('shows a one-to-one’s photo and group members’ photos, with initials for those without', () => {
    const photo = (id: string) => ({
      thumb: `/api/v1/media/${id}/thumb`,
      large: `/api/v1/media/${id}/large`
    });
    const withPhotos: ConversationItem[] = [
      {...direct, avatarPhoto: photo('ada-photo')},
      {
        ...allHands,
        members: [
          {id: 'priya', name: 'Priya Raman', photo: photo('priya-photo')},
          {id: 'theo', name: 'Theo Mensah', photo: null},
          {id: 'ada', name: 'Ada Lovelace', photo: photo('ada-photo')},
          {id: 'ben', name: 'Ben Okafor', photo: photo('ben-photo')}
        ]
      }
    ];
    renderList(withPhotos);
    const [person, group] = rows();

    expect(person!.querySelector('img')?.getAttribute('src')).toBe(photo('ada-photo').thumb);
    const groupAvatars = within(group!).getByText('+16').parentElement!;
    expect(groupAvatars.getAttribute('aria-hidden')).toBe('true');
    expect(
      Array.from(groupAvatars.querySelectorAll('img')).map(image => image.getAttribute('src'))
    ).toEqual([photo('priya-photo').thumb, photo('ada-photo').thumb]);
    // Theo has no photo: his one initial, in his colour, in the same row. Ben, fourth, doesn't show.
    expect(within(groupAvatars).getAllByText(/^[A-Z]$/).map(circle => circle.textContent)).toEqual([
      'P',
      'T',
      'A'
    ]);
    expect(within(groupAvatars).getByText('T').dataset.hue).toBeDefined();
  });

  it('opens a conversation by click or keyboard, and tells the page which', async () => {
    const {user, onAction, navigate} = renderList([direct, team]);

    await user.click(within(rows()[1]!).getByText('Design team'));
    expect(navigate.mock.calls[0]?.[0]).toBe(team.href);
    expect(onAction).toHaveBeenLastCalledWith('c2');

    await user.keyboard('{ArrowUp}{Enter}');
    expect(navigate.mock.calls[1]?.[0]).toBe(direct.href);
    expect(onAction).toHaveBeenLastCalledWith('c1');
  });

  it('marks the open conversation, for the eye and in its row’s name, and moves the mark', () => {
    // Rendered again in the same S2 Provider, so the list keeps its rows and must redraw them.
    const {rerender} = render(<ConversationList items={[direct, team]} currentId="c2" />, {
      wrapper: ({children}) => <Provider locale="en-GB">{children}</Provider>
    });
    const mark = (row: HTMLElement) => row.querySelector('[data-current-mark]');
    const [other, current] = rows();

    expect(current!.getAttribute('aria-label')).toBe(
      'Design team, current conversation, 3 hours ago. Ben: the new icons are in'
    );
    expect(other!.getAttribute('aria-label')).toBe(
      'Ada Lovelace, 3 unread, 5 minutes ago. See you at 3'
    );
    // A shape beside the row, as S2's side navigation marks its current item: not colour alone,
    // and hidden from screen readers, who hear it in the row's name.
    expect(mark(current!)?.getAttribute('aria-hidden')).toBe('true');
    expect(mark(other!)).toBeNull();

    rerender(<ConversationList items={[direct, team]} currentId="c1" />);
    const [now, before] = rows();
    expect(now!.getAttribute('aria-label')).toMatch(/^Ada Lovelace, current conversation, 3 unread, /);
    expect(mark(now!)).not.toBeNull();
    expect(mark(before!)).toBeNull();
  });

  it('says so when there are no conversations, or shows a spinner while they load', () => {
    const {rerender} = renderComponent(<ConversationList items={[]} />);
    expect(within(list()).getByText('No conversations yet')).toBeDefined();

    rerender(<ConversationList items={[]} loadingState="loading" />);
    expect(screen.getByRole('progressbar', {name: 'Loading…'})).toBeDefined();
  });
});
