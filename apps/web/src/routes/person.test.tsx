import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import type {User} from '@beacon/core';
import {reportingTrail} from '../people/ReportingLine';
import {directFixture, messagesPageFixture} from '../test/chatFixtures';
import {admin, member, owner, profileOf, summaryOf} from '../test/fixtures';
import {json, type MockHandler, personPhoto, problem, withPhoto} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {setScreenWidth} from '../test/screenWidth';
import {hasStyle} from '../test/styles';
import {breadcrumbsBox} from '../ui/breadcrumbs';

const profiles = {
  [owner.id]: profileOf(owner, {reports: [admin, member]}),
  [admin.id]: profileOf(admin, {manager: owner}),
  [member.id]: profileOf(member, {manager: owner})
};

function renderPerson(id: string, user = owner) {
  return renderApp(`/people/${id}`, {
    user,
    routes: {
      'GET /api/v1/users/:id': ({params}) =>
        params.id && profiles[params.id] ? json(profiles[params.id]) : problem(404, 'not_found')
    }
  });
}

/** The line under the profile's name: their job and department. */
function roleLine(): HTMLElement {
  return screen.getByRole('heading', {level: 1}).nextElementSibling as HTMLElement;
}

function roleLineText(): string | null {
  return roleLine().textContent;
}

/** The profile's "Manager" entry: its heading and the card under it. */
function managerBlock(): HTMLElement {
  return screen.getByRole('heading', {level: 3, name: 'Manager'}).parentElement as HTMLElement;
}

describe('person page', () => {
  it('shows who they are and how to reach them', async () => {
    renderPerson(member.id);

    expect(await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'})).toBeDefined();
    expect(roleLineText()).toBe('Software Engineer · Engineering');
    expect(screen.getByRole('link', {name: 'theo@northwind.example'}).getAttribute('href')).toBe(
      'mailto:theo@northwind.example'
    );
    expect(screen.getByText('1 Dec 2026')).toBeDefined();
    await waitFor(() => expect(document.title).toBe('Theo Mensah · Northwind'));
  });

  it('shows the profile’s shape while it loads, then the profile', async () => {
    let arrive = () => {};
    const arrived = new Promise<void>(resolve => (arrive = resolve));
    renderApp(`/people/${member.id}`, {
      routes: {
        'GET /api/v1/users/:id': async () => {
          await arrived;
          return json(profiles[member.id]);
        }
      }
    });

    // The router shows it once the profile has taken a second.
    const heading = await screen.findByRole(
      'heading',
      {level: 1, name: 'Loading profile…'},
      {timeout: 3000}
    );
    expect(within(heading).getByRole('status').textContent).toBe('Loading profile…');
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(document.title).toBe('Profile · Northwind');

    arrive();

    expect(await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'})).toBeDefined();
    expect(roleLineText()).toBe('Software Engineer · Engineering');
    expect(screen.queryByText('Loading profile…')).toBeNull();
  });

  it('links their department and location to the directory filtered by them', async () => {
    // A phone, where the directory is a list.
    setScreenWidth(390);
    const {user, router} = renderApp(`/people/${owner.id}`, {
      routes: {
        'GET /api/v1/users/:id': () => json(profiles[owner.id]),
        'GET /api/v1/users': ({url}) =>
          json({
            items: url.searchParams.get('department') === 'Operations' ? [summaryOf(owner)] : [],
            nextCursor: null
          })
      }
    });
    await screen.findByRole('heading', {level: 1, name: 'Maya Lindqvist'});

    expect(roleLineText()).toBe('Chief Operating Officer · Operations');
    const department = screen.getByRole('link', {name: 'Operations'});
    expect(department.getAttribute('href')).toBe('/people?department=Operations');
    expect(screen.getByRole('link', {name: 'Leeds'}).getAttribute('href')).toBe(
      '/people?location=Leeds'
    );

    await user.click(department);

    const directory = await screen.findByRole('grid', {name: 'People in Operations'});
    expect(await within(directory).findByRole('row', {name: /Maya Lindqvist/})).toBeDefined();
    expect(router.state.location.pathname).toBe('/people');
    expect(router.state.location.search).toEqual({department: 'Operations'});
  });

  it('links the department on its own when there’s no job title', async () => {
    const noJob = {...admin, jobTitle: null};
    renderApp(`/people/${noJob.id}`, {
      routes: {'GET /api/v1/users/:id': () => json(profileOf(noJob))}
    });
    await screen.findByRole('heading', {level: 1, name: 'Priya Raman'});

    expect(roleLineText()).toBe('People');
    // (The navigation's People link is another.)
    expect(within(roleLine()).getByRole('link', {name: 'People'}).getAttribute('href')).toBe(
      '/people?department=People'
    );
    // No location, so no Location entry.
    expect(screen.queryByText('Location')).toBeNull();
  });

  it('shows their bio as plain text, line breaks kept', async () => {
    renderPerson(owner.id);

    const about = await screen.findByRole('heading', {level: 2, name: 'About'});
    const bio = about.closest('section')?.querySelector('p:last-child');
    expect(bio?.textContent).toBe('Runs operations.\nAsk me about the office move.');
    expect(screen.getByText('Owner')).toBeDefined();
    expect(screen.getByText('she/her')).toBeDefined();
  });

  it('shows their photo, large, and their manager’s and reports’ photos small', async () => {
    renderApp(`/people/${owner.id}`, {
      routes: {
        'GET /api/v1/users/:id': () =>
          json(profileOf(withPhoto(owner, 1), {reports: [withPhoto(admin, 2), member]}))
      }
    });

    const heading = await screen.findByRole('heading', {level: 1, name: 'Maya Lindqvist'});
    const header = heading.closest('div')?.parentElement as HTMLElement;
    expect(header.querySelector('img')?.getAttribute('src')).toBe(personPhoto(1).large);
    const reports = screen.getByRole('heading', {level: 3, name: 'Direct reports (2)'});
    const images = reports.parentElement?.querySelectorAll('img') ?? [];
    expect(Array.from(images).map(image => image.getAttribute('src'))).toEqual([
      personPhoto(2).thumb
    ]);
  });

  it('links to their manager and their direct reports', async () => {
    const {user, router} = renderPerson(owner.id);

    const reports = await screen.findByRole('heading', {level: 3, name: 'Direct reports (2)'});
    const list = reports.parentElement?.querySelector('ul');
    expect(list).not.toBeNull();
    const links = within(list as HTMLElement).getAllByRole('link');
    expect(links.map(link => link.textContent)).toEqual(['Priya Raman', 'Theo Mensah']);
    expect(screen.getByText('No manager set.')).toBeDefined();

    await user.click(within(list as HTMLElement).getByRole('link', {name: 'Theo Mensah'}));

    expect(await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'})).toBeDefined();
    expect(router.state.location.pathname).toBe(`/people/${member.id}`);
    await user.click(within(managerBlock()).getByRole('link', {name: 'Maya Lindqvist'}));
    expect(await screen.findByRole('heading', {level: 1, name: 'Maya Lindqvist'})).toBeDefined();
  });

  it('moves focus to the new profile’s heading after following a link', async () => {
    const {user} = renderPerson(member.id);

    await screen.findByRole('heading', {level: 3, name: 'Manager'});
    await user.click(within(managerBlock()).getByRole('link', {name: 'Maya Lindqvist'}));

    const heading = await screen.findByRole('heading', {level: 1, name: 'Maya Lindqvist'});
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('offers to edit only your own profile; saved posts are in the account menu, not here', async () => {
    renderPerson(owner.id);
    const edit = await screen.findByRole('link', {name: 'Edit profile'});
    expect(edit.getAttribute('href')).toBe('/settings/profile');
    expect(screen.queryByRole('link', {name: 'Saved posts'})).toBeNull();
  });

  it('has no edit or saved posts link on someone else’s profile', async () => {
    renderPerson(member.id);
    await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'});
    expect(screen.queryByRole('link', {name: 'Edit profile'})).toBeNull();
    expect(screen.queryByRole('link', {name: 'Saved posts'})).toBeNull();
  });

  it('explains when the person is not in the directory', async () => {
    renderPerson('0190a5d2-0000-7000-8000-999999999999');

    expect(
      await screen.findByRole('heading', {level: 1, name: 'This person isn’t in the directory'})
    ).toBeDefined();
    expect(screen.getByRole('link', {name: 'Go to People'}).getAttribute('href')).toBe('/people');
  });

  it('offers to try again when the profile cannot be loaded', async () => {
    // Down for the page load and the automatic retry when the page appears, then back.
    let attempts = 0;
    const {user} = renderApp(`/people/${member.id}`, {
      routes: {
        'GET /api/v1/users/:id': () =>
          ++attempts <= 2 ? new Response('Bad gateway', {status: 502}) : json(profiles[member.id])
      }
    });

    expect(
      await screen.findByRole('heading', {name: 'This profile couldn’t be loaded'})
    ).toBeDefined();
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'})).toBeDefined();
  });
});

describe('the profile’s layout', () => {
  /** What the page element says about its structure: `columns`, with a side column. */
  const pageWidth = () =>
    document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth;

  /** Whether `later` comes after `earlier` in the page. */
  const follows = (earlier: Node, later: Node) =>
    Boolean(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING);

  it('puts the reporting line in a column beside the details from 1280px', async () => {
    setScreenWidth(1280);
    renderPerson(owner.id);

    const side = await screen.findByRole('region', {name: 'Reporting line'});
    expect(pageWidth()).toBe('columns');
    // Its panel: the manager, the direct reports, and the way into the org chart.
    expect(within(side).getByRole('heading', {level: 2, name: 'Reporting line'})).toBeDefined();
    expect(within(side).getByRole('heading', {level: 3, name: 'Manager'})).toBeDefined();
    expect(within(side).getByRole('heading', {level: 3, name: 'Direct reports (2)'})).toBeDefined();
    expect(within(side).getByRole('button', {name: 'Show in org chart'})).toBeDefined();
    // About and the contact details are the main column, before it in reading order.
    const details = screen.getByRole('heading', {level: 2, name: 'Contact and details'});
    expect(within(side).queryByRole('heading', {name: 'Contact and details'})).toBeNull();
    expect(follows(details, side)).toBe(true);
    expect(follows(screen.getByRole('heading', {level: 2, name: 'About'}), details)).toBe(true);
    // The header spans the page, above both columns, with the page's one h1.
    const heading = screen.getByRole('heading', {level: 1, name: 'Maya Lindqvist'});
    expect(follows(heading, details)).toBe(true);
    expect(screen.getAllByRole('heading', {level: 1})).toHaveLength(1);
  });

  it('puts the reporting line after the details below 1280px, as it’s nowhere else', async () => {
    for (const width of [1024, 390]) {
      setScreenWidth(width);
      const {unmount} = renderPerson(member.id);

      const side = await screen.findByRole('region', {name: 'Reporting line'});
      expect(within(side).getByRole('heading', {level: 3, name: 'Manager'})).toBeDefined();
      expect(
        follows(screen.getByRole('heading', {level: 2, name: 'Contact and details'}), side)
      ).toBe(true);
      unmount();
    }
  });

  it('keeps the same columns while it loads', async () => {
    setScreenWidth(1280);
    let arrive = () => {};
    const arrived = new Promise<void>(resolve => (arrive = resolve));
    renderApp(`/people/${member.id}`, {
      routes: {
        'GET /api/v1/users/:id': async () => {
          await arrived;
          return json(profiles[member.id]);
        }
      }
    });

    await screen.findByRole('heading', {level: 1, name: 'Loading profile…'}, {timeout: 3000});
    expect(pageWidth()).toBe('columns');

    arrive();

    expect(await screen.findByRole('region', {name: 'Reporting line'})).toBeDefined();
    expect(pageWidth()).toBe('columns');
  });
});

describe('messaging someone from their profile', () => {
  const conversation = directFixture(1, {lastMessage: null, lastReadMessageId: null});

  it('opens the one-to-one with them', async () => {
    const {user, api, router} = renderApp(`/people/${member.id}`, {
      routes: {
        'GET /api/v1/users/:id': () => json(profiles[member.id]),
        'POST /api/v1/conversations/direct': () => json(conversation, {status: 201}),
        'GET /api/v1/conversations/:id': () => json(conversation),
        'GET /api/v1/conversations/:id/messages': () => json(messagesPageFixture([]))
      }
    });

    await user.click(await screen.findByRole('button', {name: 'Message'}));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/chat/${conversation.id}`));
    expect(api.calls('POST /api/v1/conversations/direct')[0]?.body).toEqual({userId: member.id});
    expect(await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'})).toBeDefined();
  });

  it('says why a chat couldn’t be started', async () => {
    const {user} = renderApp(`/people/${member.id}`, {
      routes: {
        'GET /api/v1/users/:id': () => json(profiles[member.id]),
        'POST /api/v1/conversations/direct': () =>
          problem(429, 'rate_limited', {}, {'Retry-After': '20'})
      }
    });

    await user.click(await screen.findByRole('button', {name: 'Message'}));

    expect(
      await screen.findByText(
        'A chat with Theo Mensah couldn’t be started. ' +
          'You’re starting chats quickly. Try again in 20 seconds.'
      )
    ).toBeDefined();
  });

  it('isn’t offered on your own profile', async () => {
    renderPerson(owner.id);

    await screen.findByRole('heading', {level: 1, name: 'Maya Lindqvist'});
    expect(screen.queryByRole('button', {name: 'Message'})).toBeNull();
  });

  it('isn’t offered for a deactivated person', async () => {
    renderApp(`/people/${member.id}`, {
      routes: {
        'GET /api/v1/users/:id': () => json({...profiles[member.id], status: 'deactivated'})
      }
    });

    await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'});
    expect(screen.queryByRole('button', {name: 'Message'})).toBeNull();
  });
});

describe('removing someone’s photo', () => {
  /** Theo's profile, with his photo until it's removed (or found already gone, a 404). */
  function renderTheo({
    viewer = admin,
    remove
  }: {viewer?: User; remove?: MockHandler} = {}) {
    let photo = withPhoto(member, 3).photo;
    return renderApp(`/people/${member.id}`, {
      user: viewer,
      routes: {
        'GET /api/v1/users/:id': ({params}) =>
          params.id === member.id
            ? json({...profiles[member.id], photo})
            : json(profiles[params.id ?? ''] ?? {}),
        'DELETE /api/v1/users/:id/photo': async request => {
          const answer = remove ? await remove(request) : new Response(null, {status: 204});
          if (answer.ok || answer.status === 404) photo = null;
          return answer;
        }
      }
    });
  }

  const profileHeader = async () =>
    (await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'})).closest('div')
      ?.parentElement as HTMLElement;

  it('lets owners and admins remove it, after asking, and shows their initials', async () => {
    const {user, api} = renderTheo();

    const header = await profileHeader();
    expect(header.querySelector('img')?.getAttribute('src')).toBe(personPhoto(3).large);
    await user.click(within(header).getByRole('button', {name: 'Remove photo…'}));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Remove Theo Mensah’s photo?')).toBeDefined();
    expect(
      within(dialog).getByText('They can add a new one. This is recorded in the audit log.')
    ).toBeDefined();
    await user.click(within(dialog).getByRole('button', {name: 'Remove photo'}));

    expect(await screen.findByText('Photo removed')).toBeDefined();
    expect(api.calls('DELETE /api/v1/users/:id/photo')[0]?.params.id).toBe(member.id);
    await waitFor(() => expect(header.querySelector('img')).toBeNull());
    expect(within(header).getByText('TM')).toBeDefined();
    expect(within(header).queryByRole('button', {name: 'Remove photo…'})).toBeNull();
    // The button has gone, so focus goes to the profile's heading.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('heading', {level: 1, name: 'Theo Mensah'})
      )
    );
  });

  it('isn’t offered to members, on your own profile, or without a photo', async () => {
    const first = renderTheo({viewer: member});
    await profileHeader();
    expect(screen.queryByRole('button', {name: 'Remove photo…'})).toBeNull();
    first.unmount();

    // An admin's own photo goes through Edit profile.
    const own = renderApp(`/people/${admin.id}`, {
      user: withPhoto(admin, 2),
      routes: {'GET /api/v1/users/:id': () => json({...profiles[admin.id], photo: personPhoto(2)})}
    });
    await screen.findByRole('heading', {level: 1, name: 'Priya Raman'});
    expect(screen.queryByRole('button', {name: 'Remove photo…'})).toBeNull();
    own.unmount();

    renderPerson(member.id, admin);
    await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'});
    expect(screen.queryByRole('button', {name: 'Remove photo…'})).toBeNull();
  });

  it('says when the photo had already gone, and moves focus to their name', async () => {
    const {user, api} = renderTheo({remove: () => problem(404, 'not_found')});

    const header = await profileHeader();
    await user.click(within(header).getByRole('button', {name: 'Remove photo…'}));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Remove photo'})
    );

    // Someone else removed it (not this admin, so the audit log doesn't name them).
    expect(await screen.findByText('Theo Mensah’s photo was already removed')).toBeDefined();
    await waitFor(() => expect(header.querySelector('img')).toBeNull());
    expect(api.calls('GET /api/v1/users/:id').length).toBeGreaterThan(1);
    expect(screen.queryByText('Photo removed')).toBeNull();
    expect(screen.queryByText(/wasn’t removed/)).toBeNull();
    // The button has gone with the photo, so focus goes to the profile's heading.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('heading', {level: 1, name: 'Theo Mensah'})
      )
    );
  });

  it('says why it wasn’t removed, and offers to try again', async () => {
    const {user} = renderTheo({remove: () => new Response('Bad gateway', {status: 502})});

    const header = await profileHeader();
    await user.click(within(header).getByRole('button', {name: 'Remove photo…'}));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Remove photo'})
    );

    expect(
      await screen.findByText(
        'Theo Mensah’s photo wasn’t removed. Beacon ran into a problem. Try again in a moment.'
      )
    ).toBeDefined();
    expect(screen.getByRole('button', {name: 'Try again'})).toBeDefined();
  });
});

describe('reporting line', () => {
  const chartPersonOf = (user: User) => ({
    id: user.id,
    displayName: user.displayName,
    jobTitle: user.jobTitle,
    department: user.department,
    reportCount: 1
  });
  const theo = profileOf(member, {manager: admin});

  /** The breadcrumbs shown, in order: links to managers, and the person last, as plain text. */
  function trail(): string[] {
    const line = screen.getByRole('list', {name: 'Reporting line, from the top'});
    return Array.from(line.querySelectorAll(':scope > li'))
      .map(item => item.textContent ?? '')
      .filter(Boolean);
  }

  function renderWithChain(chain: MockHandler, profile = theo) {
    return renderApp(`/people/${profile.id}`, {
      user: owner,
      routes: {
        'GET /api/v1/users/:id': () => json(profile),
        'GET /api/v1/org-chart/:id/chain': chain
      }
    });
  }

  it('shows every manager from the top down to the person', async () => {
    renderWithChain(({params}) =>
      params.id === member.id
        ? json({people: [owner, admin, member].map(chartPersonOf)})
        : problem(404, 'not_found')
    );

    await waitFor(() => expect(trail()).toEqual(['Maya Lindqvist', 'Priya Raman', 'Theo Mensah']));
    const line = screen.getByRole('list', {name: 'Reporting line, from the top'});
    const top = within(line).getAllByRole('link', {name: 'Maya Lindqvist'})[0];
    expect(top?.getAttribute('href')).toBe(`/people/${owner.id}`);
    expect(within(line).queryAllByRole('link', {name: 'Theo Mensah'})).toEqual([]);
    // In a box that keeps S2's hidden copy of the crumbs, as wide as all of them, from widening
    // the page (WCAG 1.4.10).
    expect(hasStyle(line.parentElement, breadcrumbsBox)).toBe(true);
  });

  it('shows the direct manager before the rest arrives', async () => {
    let answer: (response: Response) => void = () => {};
    renderWithChain(() => new Promise<Response>(resolve => (answer = resolve)));

    await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'});
    expect(trail()).toEqual(['Priya Raman', 'Theo Mensah']);

    answer(json({people: [owner, admin, member].map(chartPersonOf)}));
    await waitFor(() => expect(trail()).toEqual(['Maya Lindqvist', 'Priya Raman', 'Theo Mensah']));
  });

  it('asks for no chain when there is no manager', async () => {
    let asked = 0;
    renderWithChain(() => {
      asked += 1;
      return problem(404, 'not_found');
    }, profileOf(owner));

    expect(await screen.findByText('No manager set.')).toBeDefined();
    expect(screen.queryByRole('list', {name: 'Reporting line, from the top'})).toBeNull();
    expect(asked).toBe(0);
  });

  it('keeps the direct manager when the rest can’t be loaded, and tries again', async () => {
    let down = true;
    const {user} = renderWithChain(() =>
      down
        ? new Response('Bad gateway', {status: 502})
        : json({people: [owner, admin, member].map(chartPersonOf)})
    );

    expect(await screen.findByText('The rest of the reporting line couldn’t be loaded')).toBeDefined();
    expect(trail()).toEqual(['Priya Raman', 'Theo Mensah']);

    down = false;
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    await waitFor(() => expect(trail()).toEqual(['Maya Lindqvist', 'Priya Raman', 'Theo Mensah']));
  });

  it('says nothing more when the person has left meanwhile', async () => {
    renderWithChain(() => problem(404, 'not_found'));

    await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'});
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(trail()).toEqual(['Priya Raman', 'Theo Mensah']);
    expect(screen.queryByText('The rest of the reporting line couldn’t be loaded')).toBeNull();
  });
});

describe('reportingTrail', () => {
  const theo = profileOf(member, {manager: admin});
  const names = (people: {displayName: string}[]) => people.map(person => person.displayName);

  it('runs from the top down to the person', () => {
    expect(names(reportingTrail(theo, [owner, admin, member]))).toEqual([
      'Maya Lindqvist',
      'Priya Raman',
      'Theo Mensah'
    ]);
  });

  it('is the direct manager and the person until the chain arrives', () => {
    expect(names(reportingTrail(theo, undefined))).toEqual(['Priya Raman', 'Theo Mensah']);
  });

  it('keeps the direct manager when the chain doesn’t end with the person', () => {
    expect(names(reportingTrail(theo, [owner, admin]))).toEqual(['Priya Raman', 'Theo Mensah']);
    expect(names(reportingTrail(theo, [member]))).toEqual(['Priya Raman', 'Theo Mensah']);
  });

  it('is empty without a manager', () => {
    expect(reportingTrail(profileOf(owner), [owner])).toEqual([]);
  });
});
