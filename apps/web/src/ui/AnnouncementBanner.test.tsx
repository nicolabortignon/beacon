// The style macros, called as plain functions, name the classes a macro call would make.
import {css, style} from '@react-spectrum/s2/style';
import {act, screen, within} from '@testing-library/react';
import {useState} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {PageHeading} from '../app/PageHeading';
import {postHref} from '../lib/links';
import {renderComponent} from '../test/renderComponent';
import {hitArea} from './hitArea';
import {type Announcement, AnnouncementBanner, AnnouncementStrip} from './AnnouncementBanner';
import {announce} from './announce';

// What it says is the announcer's business (see announce.test.ts); here, only that it asks.
vi.mock('./announce', () => ({announce: vi.fn()}));

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

function announcementFixture(n: number, overrides: Partial<Announcement> = {}): Announcement {
  return {
    id: `a${n}`,
    title: `Announcement ${n}`,
    authorName: 'Maya Lindqvist',
    groupName: 'Everyone',
    publishedAt: hoursAgo(n),
    excerpt: `What announcement ${n} says.`,
    href: postHref(`p${n}`),
    ...overrides
  };
}

const office = announcementFixture(1, {
  title: 'The office is closed on Friday',
  excerpt: 'The building is being rewired. Work from home if you can.',
  publishedAt: hoursAgo(3)
});

const articleNamed = (name: string) => screen.getByRole('article', {name});

// The classes a style sets, without the marker each style() call adds for itself.
function classesOf(styles: string): string[] {
  return styles.split(' ').filter(name => name !== '' && !name.startsWith('-macro-static-'));
}

describe('AnnouncementBanner', () => {
  it('is an article named by its title, which links to the announcement', () => {
    renderComponent(<AnnouncementBanner {...office} onAcknowledge={() => {}} />);
    const article = articleNamed('The office is closed on Friday');

    expect(within(article).getByRole('heading', {level: 2}).textContent).toBe(office.title);
    const links = within(article).getAllByRole('link');
    expect(links.map(link => link.textContent)).toEqual([office.title]);
    expect(links[0]!.getAttribute('href')).toBe('/posts/p1');
  });

  it('lets its title be pressed over at least 24px square, 44px on touch screens', () => {
    renderComponent(<AnnouncementBanner {...office} onAcknowledge={() => {}} />);

    const classes = within(articleNamed(office.title)).getByRole('link').className.split(' ');
    // A title-lg line is 23.4px (ui/hitArea.test.ts); the area is centred on the link's own box.
    expect(classes).toContain(css(hitArea(24, 44)));
    expect(classes).toEqual(expect.arrayContaining(classesOf(style({position: 'relative'}))));
  });

  it('says it is an announcement, who posted it, where and when, and what it says', () => {
    renderComponent(<AnnouncementBanner {...office} onAcknowledge={() => {}} />);
    const article = articleNamed(office.title);

    expect(within(article).getByText('Announcement')).toBeDefined();
    expect(within(article).getByText('Maya Lindqvist')).toBeDefined();
    expect(within(article).getByText('Everyone')).toBeDefined();
    const time = article.querySelector('time');
    expect(time?.getAttribute('dateTime')).toBe(office.publishedAt);
    expect(time?.textContent).toBe('3 hours ago');
    expect(within(article).getByText(office.excerpt)).toBeDefined();
    const description = document.getElementById(article.getAttribute('aria-describedby')!);
    expect(description?.textContent).toBe(office.excerpt);
  });

  it('labels its kind with a neutral S2 badge, read before the title', () => {
    renderComponent(<AnnouncementBanner {...office} onAcknowledge={() => {}} />);
    const article = articleNamed(office.title);
    const label = within(article).getByText('Announcement');
    const badge = label.closest('[role="presentation"]');

    expect(badge).not.toBeNull();
    expect(article.querySelector('p')?.textContent).not.toBe('Announcement');
    const heading = within(article).getByRole('heading', {level: 2});
    expect(badge!.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('leaves the group out when there is none', () => {
    renderComponent(
      <AnnouncementBanner {...office} groupName={undefined} onAcknowledge={() => {}} />
    );

    expect(within(articleNamed(office.title)).queryByText('Everyone')).toBeNull();
  });

  it('calls back when Acknowledge is pressed, with the keyboard too', async () => {
    const onAcknowledge = vi.fn();
    const {user} = renderComponent(
      <AnnouncementBanner {...office} onAcknowledge={onAcknowledge} />
    );
    const button = screen.getByRole('button', {name: 'Acknowledge'});

    await user.click(button);
    expect(onAcknowledge).toHaveBeenCalledTimes(1);

    await user.keyboard('{Enter}');
    expect(onAcknowledge).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(button);
  });

  it('describes Acknowledge with the title, so each button says what it acknowledges', () => {
    renderComponent(<AnnouncementBanner {...office} onAcknowledge={() => {}} />);
    const button = screen.getByRole('button', {name: 'Acknowledge'});

    const ids = button.getAttribute('aria-describedby')?.split(' ') ?? [];
    expect(ids.map(id => document.getElementById(id)?.textContent)).toContain(office.title);
  });

  it('says Dismiss for an announcement that doesn\'t ask to be acknowledged', async () => {
    const onAcknowledge = vi.fn();
    const {user} = renderComponent(
      <AnnouncementBanner
        {...office}
        requiresAcknowledgement={false}
        onAcknowledge={onAcknowledge}
      />
    );

    expect(screen.queryByRole('button', {name: 'Acknowledge'})).toBeNull();
    await user.click(screen.getByRole('button', {name: 'Dismiss'}));
    expect(onAcknowledge).toHaveBeenCalledTimes(1);
  });

  it('has no button when the reader can\'t acknowledge it, such as their own', () => {
    renderComponent(
      <AnnouncementBanner {...office} canAcknowledge={false} onAcknowledge={() => {}} />
    );

    expect(screen.getByRole('article', {name: office.title})).toBeDefined();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('is pending while acknowledging: still focusable, but pressing does nothing', async () => {
    const onAcknowledge = vi.fn();
    const {user} = renderComponent(
      <AnnouncementBanner {...office} onAcknowledge={onAcknowledge} isAcknowledging />
    );
    const button = screen.getByRole('button', {name: /Acknowledge/});

    expect(button.getAttribute('aria-disabled')).toBe('true');
    await user.click(button);
    expect(onAcknowledge).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button);
  });
});

/**
 * The strip as a page holds it: the page heading above it, and the announcements and those being
 * acknowledged in state, so a test can show a shorter list, as the page would once the server has
 * the acknowledgement, or end an acknowledgement that failed.
 */
function renderStrip(initial: Announcement[], initialAcknowledging?: ReadonlySet<string>) {
  const onAcknowledge = vi.fn();
  let setAnnouncements: (next: Announcement[]) => void = () => {};
  let setAcknowledging: (next: ReadonlySet<string>) => void = () => {};
  function Page() {
    const [announcements, set] = useState(initial);
    const [acknowledgingIds, setIds] = useState(initialAcknowledging);
    setAnnouncements = set;
    setAcknowledging = setIds;
    return (
      <>
        <PageHeading>Home</PageHeading>
        <AnnouncementStrip
          announcements={announcements}
          onAcknowledge={onAcknowledge}
          acknowledgingIds={acknowledgingIds}
        />
        <button type="button">Elsewhere</button>
      </>
    );
  }
  const result = renderComponent(<Page />);
  const show = (next: Announcement[]) => act(() => setAnnouncements(next));
  const acknowledging = (...ids: string[]) => act(() => setAcknowledging(new Set(ids)));
  /** Both at once, as a page that drops the announcement when the server answers. */
  const settle = (next: Announcement[], ...stillAcknowledging: string[]) =>
    act(() => {
      setAnnouncements(next);
      setAcknowledging(new Set(stillAcknowledging));
    });
  return {...result, onAcknowledge, show, acknowledging, settle};
}

const strip = () => screen.queryByRole('region', {name: 'Announcements'});
const acknowledgeIn = (title: string) =>
  within(articleNamed(title)).getByRole('button', {name: 'Acknowledge'});

describe('AnnouncementStrip', () => {
  const first = announcementFixture(1);
  const second = announcementFixture(2);
  const third = announcementFixture(3);

  it('is a region named "Announcements" with the banners in the given order', () => {
    renderStrip([second, first, third]);

    const titles = within(strip()!)
      .getAllByRole('article')
      .map(article => within(article).getByRole('heading').textContent);
    expect(titles).toEqual(['Announcement 2', 'Announcement 1', 'Announcement 3']);
  });

  it('shows nothing when there are no announcements', () => {
    renderStrip([]);

    expect(strip()).toBeNull();
    expect(screen.queryByRole('article')).toBeNull();
  });

  it('calls back with the id of the announcement acknowledged', async () => {
    const {user, onAcknowledge} = renderStrip([first, second]);

    await user.click(acknowledgeIn('Announcement 2'));

    expect(onAcknowledge).toHaveBeenCalledExactlyOnceWith('a2');
  });

  it('shows which announcements are being acknowledged', () => {
    renderStrip([first, second], new Set(['a2']));

    expect(acknowledgeIn('Announcement 1').getAttribute('aria-disabled')).toBeNull();
    expect(
      within(articleNamed('Announcement 2'))
        .getByRole('button', {name: /Acknowledge/})
        .getAttribute('aria-disabled')
    ).toBe('true');
  });

  it('moves focus to the next announcement once the acknowledged one goes', async () => {
    const {user, show} = renderStrip([first, second, third]);

    await user.click(acknowledgeIn('Announcement 2'));
    show([first, third]);

    expect(document.activeElement).toBe(articleNamed('Announcement 3'));
    expect(announce).toHaveBeenCalledExactlyOnceWith('Announcement acknowledged');
  });

  it('moves focus to the previous announcement when the last one goes', async () => {
    const {user, show} = renderStrip([first, second, third]);

    // Each banner is two tab stops, its title and Acknowledge; the banner itself is not one.
    for (let stop = 0; stop < 6; stop++) await user.tab();
    expect(document.activeElement).toBe(acknowledgeIn('Announcement 3'));
    await user.keyboard('{Enter}');
    show([first, second]);

    expect(document.activeElement).toBe(articleNamed('Announcement 2'));
    expect(announce).toHaveBeenCalledExactlyOnceWith('Announcement acknowledged');
  });

  it('moves focus to the page heading when none are left', async () => {
    const {user, show} = renderStrip([first]);

    await user.click(acknowledgeIn('Announcement 1'));
    show([]);

    expect(strip()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('heading', {name: 'Home', level: 1}));
    expect(announce).toHaveBeenCalledExactlyOnceWith('Announcement acknowledged');
  });

  it('leaves focus alone when the reader has moved on before the announcement goes', async () => {
    const {user, show} = renderStrip([first, second]);

    await user.click(acknowledgeIn('Announcement 1'));
    const elsewhere = screen.getByRole('button', {name: 'Elsewhere'});
    act(() => elsewhere.focus());
    show([second]);

    expect(document.activeElement).toBe(elsewhere);
    expect(announce).toHaveBeenCalledExactlyOnceWith('Announcement acknowledged');
  });

  it('neither moves focus nor announces when one leaves unacknowledged', async () => {
    const {user, show} = renderStrip([first, second]);

    await user.click(acknowledgeIn('Announcement 2'));
    show([second]);

    expect(document.activeElement).toBe(acknowledgeIn('Announcement 2'));
    expect(announce).not.toHaveBeenCalled();
  });

  it('says "Announcement dismissed" when the one that went was dismissed', async () => {
    const notice = announcementFixture(4, {requiresAcknowledgement: false});
    const {user, show} = renderStrip([first, notice]);

    await user.click(within(articleNamed('Announcement 4')).getByRole('button', {name: 'Dismiss'}));
    show([first]);

    expect(announce).toHaveBeenCalledExactlyOnceWith('Announcement dismissed');
    expect(document.activeElement).toBe(articleNamed('Announcement 1'));
  });

  it('announces each acknowledgement', async () => {
    const {user, show} = renderStrip([first, second]);

    await user.click(acknowledgeIn('Announcement 1'));
    show([second]);
    await user.click(acknowledgeIn('Announcement 2'));
    show([]);

    expect(announce).toHaveBeenCalledTimes(2);
    expect(announce).toHaveBeenLastCalledWith('Announcement acknowledged');
  });

  it('announces an acknowledgement whether the banner leaves with its request or just before', async () => {
    const {user, acknowledging, settle, show} = renderStrip([first, second, third]);

    await user.click(acknowledgeIn('Announcement 1'));
    acknowledging('a1');
    settle([second, third]);
    expect(announce).toHaveBeenCalledExactlyOnceWith('Announcement acknowledged');

    await user.click(acknowledgeIn('Announcement 2'));
    acknowledging('a2');
    show([third]);
    acknowledging();
    expect(announce).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(articleNamed('Announcement 3'));
  });

  it('forgets an acknowledgement that failed, so the banner leaving later is not announced', async () => {
    const {user, acknowledging, show} = renderStrip([first, second]);

    await user.click(acknowledgeIn('Announcement 2'));
    acknowledging('a2');
    // The request failed: it ends, and the banner stays.
    acknowledging();
    expect(acknowledgeIn('Announcement 2').getAttribute('aria-disabled')).toBeNull();
    // Later the announcement ends elsewhere, with focus still on its button.
    show([first]);

    expect(announce).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(articleNamed('Announcement 1'));
  });

  it('still announces an acknowledgement pressed again after one that failed', async () => {
    const {user, acknowledging, settle} = renderStrip([first, second]);

    await user.click(acknowledgeIn('Announcement 2'));
    acknowledging('a2');
    acknowledging();
    await user.click(acknowledgeIn('Announcement 2'));
    acknowledging('a2');
    settle([first]);

    expect(announce).toHaveBeenCalledExactlyOnceWith('Announcement acknowledged');
  });
});
