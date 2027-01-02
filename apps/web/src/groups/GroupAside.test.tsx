import type {GroupMember} from '@beacon/core';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {
  admin,
  design,
  groupFixture,
  groupRefOf,
  member,
  owner,
  summaryOf
} from '../test/fixtures';
import {json, type MockRoutes} from '../test/mockApi';
import {renderComponent} from '../test/renderComponent';
import {measure} from '../ui/layout' with {type: 'macro'};
import {GroupAside, PostGroupAside} from './GroupAside';

const MEMBERS = 'GET /api/v1/groups/:id/members';

// The classes of the readable measure (`measure()`, 72ch), leaving out the style's marker class.
const MEASURE = style({...measure()})
  .split(/\s+/)
  .filter(name => name !== '' && !name.startsWith('-macro'));

// The classes of a row that doesn't wrap: the faces with "+N" after them, on one line.
const ROW = style({flexDirection: 'row', flexWrap: 'nowrap'})
  .split(/\s+/)
  .filter(name => name !== '' && !name.startsWith('-macro'));

function asMember(user: typeof owner, role: GroupMember['role']): GroupMember {
  return {user: summaryOf(user), role, joinedAt: '2026-12-01T09:00:00Z', isRequired: null};
}

const members = [asMember(owner, 'admin'), asMember(admin, 'moderator'), asMember(member, 'member')];

function membersRoute(items: GroupMember[] = members): MockRoutes {
  return {[MEMBERS]: () => json({items, nextCursor: null})};
}

/** The panel under the level-2 heading `name`: its section. */
function panel(name: string): HTMLElement {
  const heading = screen.getByRole('heading', {level: 2, name});
  const section = heading.closest('section');
  expect(section).not.toBeNull();
  return section!;
}

describe('GroupAside', () => {
  it('sums up what the group is about, with a way to the rest of it', async () => {
    renderComponent(<GroupAside group={design} />, {routes: membersRoute()});

    const about = panel('About');
    const text = within(about).getByText('Critiques, research and the design system.');
    // At a readable length (and clipped to a few lines: the About tab has the rest).
    expect([...text.classList]).toEqual(expect.arrayContaining(MEASURE));
    expect(within(about).getByText('Privacy')).toBeDefined();
    expect(within(about).getByText('Open')).toBeDefined();
    expect(within(about).getByText('Who can post')).toBeDefined();
    expect(within(about).getByText('All members')).toBeDefined();
    expect(
      within(about).getByRole('link', {name: 'More about this group'}).getAttribute('href')
    ).toBe(`/groups/${design.id}?tab=about`);
    // The panels come in reading order: what it's about, then who's in it.
    const order = about.compareDocumentPosition(panel('Members'));
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says when the group has no description yet', () => {
    renderComponent(<GroupAside group={groupFixture(9, {description: ''})} />, {
      routes: membersRoute()
    });

    expect(within(panel('About')).getByText('No description yet.')).toBeDefined();
  });

  it('shows its first members’ faces and a way to see them all', async () => {
    const {api} = renderComponent(<GroupAside group={design} />, {routes: membersRoute()});

    const section = panel('Members');
    expect(
      within(section).getByRole('link', {name: 'See all 8 members'}).getAttribute('href')
    ).toBe(`/groups/${design.id}?tab=members`);
    // The faces are for the eye (the link says how many there are): three of the eight, each
    // by their first initial at this size, and the rest counted.
    const faces = (await within(section).findByText('+5')).closest('[aria-hidden="true"]');
    expect(faces?.textContent).toBe('MPT+5');
    // The count goes beside the faces, where the panel has room, rather than under them.
    expect(faces?.className.split(' ')).toEqual(expect.arrayContaining(ROW));
    // The first page of members, unsearched: the Members tab's own first request.
    const request = api.calls(MEMBERS)[0];
    expect(request?.params.id).toBe(design.id);
    expect(request?.url.searchParams.get('q')).toBeNull();
  });

  it('says “See the 1 member” for a group of one', () => {
    renderComponent(<GroupAside group={groupFixture(9, {memberCount: 1})} />, {
      routes: membersRoute([asMember(owner, 'admin')])
    });

    expect(within(panel('Members')).getByRole('link', {name: 'See the 1 member'})).toBeDefined();
  });

  it('offers to try again when its members can’t be loaded, keeping the way to them', async () => {
    let attempts = 0;
    const {user} = renderComponent(<GroupAside group={design} />, {
      routes: {
        [MEMBERS]: () =>
          ++attempts === 1
            ? new Response('Bad gateway', {status: 502})
            : json({items: members, nextCursor: null})
      }
    });

    const alert = await within(panel('Members')).findByRole('alert');
    expect(within(alert).getByRole('heading', {name: 'Members couldn’t be loaded'})).toBeDefined();
    expect(screen.getByRole('link', {name: 'See all 8 members'})).toBeDefined();

    await user.click(within(alert).getByRole('button', {name: 'Try again'}));

    expect(await within(panel('Members')).findByText('+5')).toBeDefined();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('PostGroupAside', () => {
  it('sums up the post’s group, with a way to it', async () => {
    const {api} = renderComponent(<PostGroupAside group={groupRefOf(design)} />, {
      routes: {'GET /api/v1/groups/:id': () => json(design)}
    });

    const section = panel('Design');
    expect(
      await within(section).findByText('Critiques, research and the design system.')
    ).toBeDefined();
    expect(within(section).getByText('Open')).toBeDefined();
    expect(within(section).getByText('All members')).toBeDefined();
    expect(within(section).getByRole('link', {name: 'Go to Design'}).getAttribute('href')).toBe(
      `/groups/${design.id}`
    );
    // A post's page needs no way to the group's tabs besides the group itself, nor its members.
    expect(screen.queryByRole('link', {name: 'More about this group'})).toBeNull();
    expect(screen.queryByRole('heading', {name: 'Members'})).toBeNull();
    expect(api.calls(MEMBERS)).toHaveLength(0);
    expect(api.calls('GET /api/v1/groups/:id')[0]?.params.id).toBe(design.id);
  });

  it('keeps the way to the group while it loads', () => {
    renderComponent(<PostGroupAside group={groupRefOf(design)} />, {
      routes: {'GET /api/v1/groups/:id': () => new Promise<Response>(() => {})}
    });

    expect(screen.getByRole('link', {name: 'Go to Design'})).toBeDefined();
    expect(screen.queryByText('Critiques, research and the design system.')).toBeNull();
  });

  it('offers to try again when the group can’t be loaded, keeping the way to it', async () => {
    let attempts = 0;
    const {user} = renderComponent(<PostGroupAside group={groupRefOf(design)} />, {
      routes: {
        'GET /api/v1/groups/:id': () =>
          ++attempts === 1 ? new Response('Bad gateway', {status: 502}) : json(design)
      }
    });

    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByRole('heading', {name: 'About Design couldn’t be loaded'})
    ).toBeDefined();
    expect(screen.getByRole('link', {name: 'Go to Design'})).toBeDefined();

    await user.click(within(alert).getByRole('button', {name: 'Try again'}));

    expect(await screen.findByText('Critiques, research and the design system.')).toBeDefined();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});
