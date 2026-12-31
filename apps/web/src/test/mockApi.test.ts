import {describe, expect, it} from 'vitest';
import {json, mockApi, noContent} from './mockApi';

const url = (path: string) => `${window.location.origin}${path}`;

describe('mockApi', () => {
  it('refuses unsafe requests without X-Beacon-Client: web, like the server', async () => {
    const api = mockApi({routes: {'DELETE /api/v1/invites/:id': () => noContent()}});

    const refused = await fetch(new Request(url('/api/v1/invites/1'), {method: 'DELETE'}));
    const allowed = await fetch(
      new Request(url('/api/v1/invites/1'), {method: 'DELETE', headers: {'X-Beacon-Client': 'web'}})
    );

    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({code: 'forbidden'});
    expect(allowed.status).toBe(204);
    // The refused request never reached the handler, but is still recorded for assertions.
    expect(api.calls('DELETE /api/v1/invites/:id')).toHaveLength(2);
  });

  it('lets safe requests through without the header', async () => {
    mockApi({routes: {'GET /api/v1/invites': () => json({items: []})}});

    const response = await fetch(new Request(url('/api/v1/invites')));

    expect(response.status).toBe(200);
  });
});
