import { describe, expect, it, vi } from 'vitest';
import { acknowledgementFixture, announcementFixture, authorsAnnouncementFixture } from '../test/announcementFixtures';
import { createApiClient, type ApiFetch } from './api';
import {
  ANNOUNCEMENTS_PAGE_SIZE,
  acknowledgeAnnouncement,
  endAnnouncement,
  getAnnouncement,
  getPendingAnnouncements,
  listAcknowledgements,
  listAnnouncements,
  parseAnnouncement,
  publishAnnouncement,
  unpublishAnnouncement,
} from './announcementsApi';

const ORIGIN = 'https://beacon.example.com';

function clientAnswering(status: number, body?: unknown) {
  const fetch = vi.fn<ApiFetch>(async () => ({
    status,
    headers: { get: () => null },
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  }));
  return { fetch, api: createApiClient({ baseUrl: ORIGIN, token: 'tok', fetch }) };
}

const first = announcementFixture(2);
const second = announcementFixture(1, { requiresAcknowledgement: false });
const reported = authorsAnnouncementFixture(3, { endedAt: '2027-01-01T12:00:00Z', viewer: { acknowledgedAt: null } });

describe('getPendingAnnouncements', () => {
  it('asks for the reader’s pending announcements, and whether they may publish', async () => {
    const { fetch, api } = clientAnswering(200, { items: [first, second], viewerCanPublish: true });
    expect(await getPendingAnnouncements(api)).toEqual({ ok: true, data: { items: [first, second], viewerCanPublish: true } });
    expect(fetch.mock.calls[0]![0]).toBe(`${ORIGIN}/api/v1/announcements/pending`);
    expect(fetch.mock.calls[0]![1].method).toBe('GET');
  });

  it('drops a malformed announcement but keeps the rest, and reads a missing permission as no', async () => {
    const { api } = clientAnswering(200, { items: [first, { ...second, title: 7 }, second] });
    expect(await getPendingAnnouncements(api)).toEqual({ ok: true, data: { items: [first, second], viewerCanPublish: false } });
  });

  it('refuses an answer without a list', async () => {
    for (const body of [{ viewerCanPublish: true }, null, []]) {
      const { api } = clientAnswering(200, body);
      expect(await getPendingAnnouncements(api)).toMatchObject({ ok: false, error: { kind: 'invalid-response' } });
    }
  });
});

describe('listAnnouncements', () => {
  it('asks for the newest announcements, 20 at a time, then the next page', async () => {
    const { fetch, api } = clientAnswering(200, { items: [reported, first], nextCursor: 'c2', viewerCanPublish: true });
    expect(await listAnnouncements(api, {})).toEqual({ ok: true, data: { items: [reported, first], nextCursor: 'c2', viewerCanPublish: true } });
    expect(ANNOUNCEMENTS_PAGE_SIZE).toBe(20);
    expect(fetch.mock.calls[0]![0]).toBe(`${ORIGIN}/api/v1/announcements?limit=20`);
    await listAnnouncements(api, { cursor: 'c2' });
    expect(fetch.mock.calls[1]![0]).toBe(`${ORIGIN}/api/v1/announcements?cursor=c2&limit=20`);
  });

  it('refuses a page with a malformed cursor', async () => {
    const { api } = clientAnswering(200, { items: [], nextCursor: 3 });
    expect(await listAnnouncements(api, {})).toMatchObject({ ok: false, error: { kind: 'invalid-response' } });
  });
});

describe('one announcement', () => {
  it('reads it, with its report', async () => {
    const { fetch, api } = clientAnswering(200, reported);
    expect(await getAnnouncement(api, reported.id)).toEqual({ ok: true, data: reported });
    expect(fetch.mock.calls[0]![0]).toBe(`${ORIGIN}/api/v1/announcements/${reported.id}`);
  });

  it('acknowledges (or dismisses) it with the same request', async () => {
    const acknowledged = { ...first, viewer: { ...first.viewer, acknowledgedAt: '2027-01-01T10:00:00Z' } };
    const { fetch, api } = clientAnswering(200, acknowledged);
    expect(await acknowledgeAnnouncement(api, first.id)).toEqual({ ok: true, data: acknowledged });
    expect(fetch.mock.calls[0]![0]).toBe(`${ORIGIN}/api/v1/announcements/${first.id}/acknowledge`);
    expect(fetch.mock.calls[0]![1].method).toBe('POST');
  });

  it('publishes a post, ends an announcement and takes it back', async () => {
    const published = clientAnswering(201, reported);
    const request = { postId: 'p-3', title: 'Office move', requiresAcknowledgement: false };
    expect(await publishAnnouncement(published.api, request)).toEqual({ ok: true, data: reported });
    expect(published.fetch.mock.calls[0]![0]).toBe(`${ORIGIN}/api/v1/announcements`);
    expect(published.fetch.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: JSON.stringify(request) });

    const ended = clientAnswering(200, reported);
    expect(await endAnnouncement(ended.api, reported.id)).toEqual({ ok: true, data: reported });
    expect(ended.fetch.mock.calls[0]![0]).toBe(`${ORIGIN}/api/v1/announcements/${reported.id}/end`);
    expect(ended.fetch.mock.calls[0]![1].method).toBe('POST');

    const unpublished = clientAnswering(204);
    expect(await unpublishAnnouncement(unpublished.api, reported.id)).toEqual({ ok: true, data: undefined });
    expect(unpublished.fetch.mock.calls[0]![0]).toBe(`${ORIGIN}/api/v1/announcements/${reported.id}`);
    expect(unpublished.fetch.mock.calls[0]![1].method).toBe('DELETE');
  });

  it('refuses an announcement missing what the screens show', async () => {
    for (const broken of [
      { ...first, author: null },
      { ...first, group: undefined },
      { ...first, viewer: { ...first.viewer, canAcknowledge: 'yes' } },
      { ...first, report: { audience: 3, acknowledged: -1 } },
      { ...first, endedAt: 5 },
    ]) {
      expect(parseAnnouncement(broken)).toBeUndefined();
    }
  });
});

describe('listAcknowledgements', () => {
  it('asks who has acknowledged it, or who hasn’t, with the list’s total', async () => {
    const page = { items: [acknowledgementFixture(1)], nextCursor: 'c2', total: 12 };
    const { fetch, api } = clientAnswering(200, page);
    expect(await listAcknowledgements(api, reported.id, 'acknowledged', {})).toEqual({ ok: true, data: page });
    expect(fetch.mock.calls[0]![0]).toBe(`${ORIGIN}/api/v1/announcements/${reported.id}/acknowledgements?status=acknowledged&limit=20`);
    await listAcknowledgements(api, reported.id, 'pending', { cursor: 'c2' });
    expect(fetch.mock.calls[1]![0]).toBe(`${ORIGIN}/api/v1/announcements/${reported.id}/acknowledgements?status=pending&cursor=c2&limit=20`);
  });

  it('counts at least the people it lists, and drops malformed entries', async () => {
    const { api } = clientAnswering(200, { items: [acknowledgementFixture(1, null), { user: null }], nextCursor: null });
    expect(await listAcknowledgements(api, reported.id, 'pending', {})).toEqual({
      ok: true,
      data: { items: [acknowledgementFixture(1, null)], nextCursor: null, total: 1 },
    });
  });
});
