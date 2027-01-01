import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {admin, colleagues, member, owner, profileOf} from '../test/fixtures';
import {json, type MockHandler, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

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

describe('person page', () => {
  it('shows who they are and how to reach them', async () => {
    renderPerson(member.id);

    expect(await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'})).toBeDefined();
    expect(screen.getByText('Software Engineer · Engineering')).toBeDefined();
    expect(screen.getByRole('link', {name: 'theo@northwind.example'}).getAttribute('href')).toBe(
      'mailto:theo@northwind.example'
    );
    expect(screen.getByText('1 Dec 2026')).toBeDefined();
    await waitFor(() => expect(document.title).toBe('Theo Mensah · Beacon'));
  });

  it('shows their bio as plain text, line breaks kept', async () => {
    renderPerson(owner.id);

    const about = await screen.findByRole('heading', {level: 2, name: 'About'});
    const bio = about.closest('section')?.querySelector('p:last-child');
    expect(bio?.textContent).toBe('Runs operations.\nAsk me about the office move.');
    expect(screen.getByText('Owner')).toBeDefined();
    expect(screen.getByText('she/her')).toBeDefined();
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
    await user.click(screen.getByRole('link', {name: 'Maya Lindqvist'}));
    expect(await screen.findByRole('heading', {level: 1, name: 'Maya Lindqvist'})).toBeDefined();
  });

  it('moves focus to the new profile’s heading after following a link', async () => {
    const {user} = renderPerson(member.id);

    await user.click(await screen.findByRole('link', {name: 'Maya Lindqvist'}));

    const heading = await screen.findByRole('heading', {level: 1, name: 'Maya Lindqvist'});
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('offers to edit only your own profile', async () => {
    renderPerson(owner.id);
    const edit = await screen.findByRole('link', {name: 'Edit profile'});
    expect(edit.getAttribute('href')).toBe('/settings/profile');
  });

  it('has no edit link on someone else’s profile', async () => {
    renderPerson(member.id);
    await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'});
    expect(screen.queryByRole('link', {name: 'Edit profile'})).toBeNull();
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

describe('reporting line', () => {
  const chartPersonOf = (user: {id: string; displayName: string; jobTitle: string | null; department: string | null}) => ({
    id: user.id,
    displayName: user.displayName,
    jobTitle: user.jobTitle,
    department: user.department,
    reportCount: 1
  });
  const theo = profileOf(member, {manager: admin});

  function managerNames(): string[] {
    const line = screen.getByRole('list', {name: 'Reports to, from the top'});
    return within(line)
      .getAllByRole('link')
      .map(link => link.textContent ?? '');
  }

  function renderWithChain(chain: MockHandler, profile = theo, user = owner) {
    return renderApp(`/people/${profile.id}`, {
      user,
      routes: {
        'GET /api/v1/users/:id': () => json(profile),
        'GET /api/v1/org-chart/:id/chain': chain
      }
    });
  }

  it('shows every manager from the top down to the direct one', async () => {
    renderWithChain(({params}) =>
      params.id === member.id
        ? json({people: [owner, admin, member].map(chartPersonOf)})
        : problem(404, 'not_found')
    );

    expect(await screen.findByRole('heading', {level: 3, name: 'Reports to'})).toBeDefined();
    await waitFor(() => expect(managerNames()).toEqual(['Maya Lindqvist', 'Priya Raman']));
  });

  it('shows the direct manager before the rest arrives', async () => {
    let answer: (response: Response) => void = () => {};
    renderWithChain(() => new Promise<Response>(resolve => (answer = resolve)));

    await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'});
    expect(managerNames()).toEqual(['Priya Raman']);

    answer(json({people: [owner, admin, member].map(chartPersonOf)}));
    await waitFor(() => expect(managerNames()).toEqual(['Maya Lindqvist', 'Priya Raman']));
  });

  it('asks for no chain when there is no manager', async () => {
    let asked = 0;
    renderWithChain(() => {
      asked += 1;
      return problem(404, 'not_found');
    }, profileOf(owner));

    expect(await screen.findByText('No manager set.')).toBeDefined();
    expect(screen.queryByRole('list', {name: 'Reports to, from the top'})).toBeNull();
    expect(asked).toBe(0);
  });

  it('collapses a long line, and shows the rest on request', async () => {
    const managers = colleagues(6).map(person => ({...person, reportCount: 1}));
    const {user} = renderWithChain(() =>
      json({people: [...managers, chartPersonOf(member)]})
    , profileOf(member, {manager: {...admin, ...managers[5]!, id: managers[5]!.id}}));

    const more = await screen.findByRole('button', {name: 'Show 3 more managers'});
    expect(managerNames()).toEqual(['Colleague 100', 'Colleague 104', 'Colleague 105']);

    await user.click(more);

    expect(managerNames()).toEqual([
      'Colleague 100',
      'Colleague 101',
      'Colleague 102',
      'Colleague 103',
      'Colleague 104',
      'Colleague 105'
    ]);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('link', {name: 'Colleague 101'}))
    );
  });

  it('keeps the direct manager when the rest can’t be loaded, and tries again', async () => {
    let down = true;
    const {user} = renderWithChain(() =>
      down
        ? new Response('Bad gateway', {status: 502})
        : json({people: [owner, admin, member].map(chartPersonOf)})
    );

    expect(await screen.findByText('The rest of the reporting line couldn’t be loaded')).toBeDefined();
    expect(managerNames()).toEqual(['Priya Raman']);

    down = false;
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    await waitFor(() => expect(managerNames()).toEqual(['Maya Lindqvist', 'Priya Raman']));
  });

  it('says nothing more when the person has left meanwhile', async () => {
    renderWithChain(() => problem(404, 'not_found'));

    await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'});
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(managerNames()).toEqual(['Priya Raman']);
    expect(screen.queryByText('The rest of the reporting line couldn’t be loaded')).toBeNull();
  });
});
