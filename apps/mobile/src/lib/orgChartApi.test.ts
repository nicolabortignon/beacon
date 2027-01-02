import type { OrgChartPerson } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { createApiClient, type ApiFetch } from './api';
import { ORG_CHART_PAGE_SIZE, getOrgChartChain, getOrgChartReports, getOrgChartTop, parseOrgChartPerson } from './orgChartApi';

const ada: OrgChartPerson = {
  id: '01890a5d-ac96-774b-bcce-b302099a8057',
  displayName: 'Ada Lovelace',
  jobTitle: 'Analyst',
  department: 'Engines',
  photo: null,
  reportCount: 4,
};
const ben: OrgChartPerson = { id: 'b', displayName: 'Ben Okafor', jobTitle: null, department: null, photo: null, reportCount: 0 };

function clientAnswering(status: number, body?: unknown) {
  const fetch = vi.fn<ApiFetch>(async () => ({
    status,
    headers: { get: () => null },
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  }));
  return { fetch, api: createApiClient({ baseUrl: 'https://beacon.example.com', token: 'tok', fetch }) };
}

describe('getOrgChartTop', () => {
  it('asks for the top of the chart, 100 at a time', async () => {
    const { fetch, api } = clientAnswering(200, { items: [ada], nextCursor: null });
    expect(await getOrgChartTop(api, {})).toEqual({ ok: true, data: { items: [ada], nextCursor: null } });
    expect(ORG_CHART_PAGE_SIZE).toBe(100);
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/org-chart?limit=100');
  });

  it('passes the cursor for the next page', async () => {
    const { fetch, api } = clientAnswering(200, { items: [], nextCursor: null });
    await getOrgChartTop(api, { cursor: 'c2' });
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/org-chart?cursor=c2&limit=100');
  });

  it('drops malformed people but keeps the rest', async () => {
    const { api } = clientAnswering(200, {
      items: [ada, { id: 'x', displayName: 'No count' }, { ...ben, reportCount: -1 }, { ...ben, reportCount: 1.5 }, ben],
      nextCursor: 'c2',
    });
    expect(await getOrgChartTop(api, {})).toEqual({ ok: true, data: { items: [ada, ben], nextCursor: 'c2' } });
  });

  it('refuses a page without items or with a malformed cursor', async () => {
    for (const body of [{ nextCursor: null }, { items: [], nextCursor: 3 }, null, []]) {
      const { api } = clientAnswering(200, body);
      expect(await getOrgChartTop(api, {})).toMatchObject({ ok: false, error: { kind: 'invalid-response' } });
    }
  });
});

describe('getOrgChartReports', () => {
  it("asks for a person's direct reports, with the ID encoded", async () => {
    const { fetch, api } = clientAnswering(200, { items: [ben], nextCursor: null });
    expect(await getOrgChartReports(api, 'a/b', { cursor: 'c3' })).toEqual({ ok: true, data: { items: [ben], nextCursor: null } });
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/org-chart/a%2Fb/reports?cursor=c3&limit=100');
  });

  it('reports a person who is not found', async () => {
    const { api } = clientAnswering(404, { type: 'about:blank', title: 'Not found', status: 404, code: 'not_found' });
    expect(await getOrgChartReports(api, ada.id, {})).toMatchObject({ ok: false, error: { kind: 'http', status: 404, code: 'not_found' } });
  });
});

describe('getOrgChartChain', () => {
  it('returns the chain from the top down to the person', async () => {
    const { fetch, api } = clientAnswering(200, { people: [ada, ben] });
    expect(await getOrgChartChain(api, ben.id)).toEqual({ ok: true, data: { people: [ada, ben] } });
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/org-chart/b/chain');
  });

  it('refuses a chain with any malformed person, or an empty one', async () => {
    for (const body of [{ people: [ada, { id: 'x' }] }, { people: [] }, { people: 'ada' }, {}]) {
      const { api } = clientAnswering(200, body);
      expect(await getOrgChartChain(api, ada.id)).toMatchObject({ ok: false, error: { kind: 'invalid-response' } });
    }
  });
});

describe('parseOrgChartPerson', () => {
  it('reads missing job fields as empty and refuses wrong types', () => {
    expect(parseOrgChartPerson({ id: 'b', displayName: 'Ben Okafor', reportCount: 0 })).toEqual(ben);
    expect(parseOrgChartPerson({ ...ada, jobTitle: 7 })).toBeUndefined();
    expect(parseOrgChartPerson({ ...ada, displayName: null })).toBeUndefined();
    expect(parseOrgChartPerson({ ...ada, reportCount: '4' })).toBeUndefined();
  });
});
