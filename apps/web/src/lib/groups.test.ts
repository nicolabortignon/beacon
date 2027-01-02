import {CLIENT_HEADER, type GroupRole} from '@beacon/core';
import {describe, expect, it, vi} from 'vitest';
import {json, noContent} from '../test/mockApi';
import {canRemoveMember, groupsApi, memberRemoval} from './groups';

/** Answers every request with `response`, and keeps the requests. */
function answerWith(response: () => Response) {
  const requests: Request[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(input instanceof Request ? input : new Request(input, init));
      return response();
    })
  );
  return requests;
}

describe('groupsApi', () => {
  it('lists the caller’s groups, and discovers others with only the query values given', async () => {
    const requests = answerWith(() => json({items: [], nextCursor: null}));

    await groupsApi.mine();
    await groupsApi.discover({q: '', cursor: null});
    await groupsApi.members('g1', {q: 'ada', cursor: 'c2', limit: 10});

    const [mine, discover, members] = requests.map(request => new URL(request.url));
    expect(mine?.pathname).toBe('/api/v1/groups');
    expect([...(mine?.searchParams ?? [])]).toEqual([['scope', 'mine']]);
    expect([...(discover?.searchParams ?? [])]).toEqual([
      ['scope', 'discover'],
      ['limit', '25']
    ]);
    expect(members?.pathname).toBe('/api/v1/groups/g1/members');
    expect([...(members?.searchParams ?? [])]).toEqual([
      ['q', 'ada'],
      ['cursor', 'c2'],
      ['limit', '10']
    ]);
  });

  it('names the client on writes, with every ID in the path encoded', async () => {
    const requests = answerWith(() => noContent());

    await groupsApi.approveRequest('g 1', 'r/1');
    await groupsApi.removeMember('g1', 'u?1');

    const [approve, remove] = requests;
    expect(approve?.method).toBe('POST');
    expect(new URL(approve?.url ?? '').pathname).toBe(
      '/api/v1/groups/g%201/join-requests/r%2F1/approve'
    );
    expect(approve?.headers.get(CLIENT_HEADER)).toBe('web');
    expect(remove?.method).toBe('DELETE');
    expect(new URL(remove?.url ?? '').pathname).toBe('/api/v1/groups/g1/members/u%3F1');
    expect(remove?.headers.get(CLIENT_HEADER)).toBe('web');
  });
});

const ME = 'me';
const THEM = 'them';

function offer(
  viewerRole: GroupRole | null,
  role: GroupRole,
  {isCompany = false, userId = THEM} = {}
) {
  return canRemoveMember({
    group: {isCompany, viewerRole},
    member: {role, user: {id: userId}},
    viewerId: ME
  });
}

describe('canRemoveMember (the plan’s rules table)', () => {
  it.each([
    ['admin', 'admin', true],
    ['admin', 'moderator', true],
    ['admin', 'member', true],
    ['moderator', 'admin', false],
    ['moderator', 'moderator', false],
    ['moderator', 'member', true],
    ['member', 'member', false],
    [null, 'member', false]
  ] as const)('a group %s removing a %s: %s', (viewerRole, role, expected) => {
    expect(offer(viewerRole, role)).toBe(expected);
  });

  it('never offers it in the company group', () => {
    expect(offer('admin', 'member', {isCompany: true})).toBe(false);
  });

  it('never offers it on yourself: you leave instead', () => {
    expect(offer('admin', 'admin', {userId: ME})).toBe(false);
  });

  it('offers it as unavailable for someone the organisation requires, to whoever could remove them', () => {
    const removal = (viewerRole: GroupRole, isRequired: boolean | null) =>
      memberRemoval({
        group: {isCompany: false, viewerRole},
        member: {role: 'member', user: {id: THEM}, isRequired},
        viewerId: ME
      });
    expect(removal('admin', true)).toBe('required');
    expect(removal('moderator', true)).toBe('required');
    expect(removal('admin', false)).toBe('available');
    expect(removal('admin', null)).toBe('available');
    expect(removal('member', true)).toBe('none');
    expect(
      canRemoveMember({
        group: {isCompany: false, viewerRole: 'admin'},
        member: {role: 'member', user: {id: THEM}, isRequired: true},
        viewerId: ME
      })
    ).toBe(false);
  });
});
