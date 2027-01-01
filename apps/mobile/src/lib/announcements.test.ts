import type { Post } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { COMPANY_GROUP, MAYA, announcementFixture, authorsAnnouncementFixture, pendingFixture } from '../test/announcementFixtures';
import { postPlaceholders, postViewer } from '../test/fixtures';
import type { ApiError } from './api';
import {
  ACKNOWLEDGE_GONE_MESSAGE,
  acknowledgeFailureDialog,
  actionFailureDialog,
  announcementDestination,
  announcementMeta,
  bannerOf,
  createAnnouncementsStore,
  isGoneAnyway,
  mayListAnnouncements,
  mayPublishAnnouncement,
  publishFailure,
  publishRequest,
  reportEmptyState,
  reportMeter,
  reportSegments,
  reportSummary,
  validatePublish,
} from './announcements';
import { MINUTE_MS } from './time';

const http = (status: number, code: Extract<ApiError, { kind: 'http' }>['code'] = null, extra: Partial<Extract<ApiError, { kind: 'http' }>> = {}): ApiError => ({
  kind: 'http',
  status,
  code,
  title: null,
  detail: null,
  fieldErrors: [],
  retryAfterSeconds: null,
  ...extra,
});

describe('the announcements store', () => {
  const first = announcementFixture(2);
  const second = announcementFixture(1);

  it('keeps the latest pending list, telling subscribers once per change', () => {
    const store = createAnnouncementsStore();
    const listener = vi.fn();
    store.subscribe(listener);
    expect(store.snapshot().pending).toBeNull();
    store.fetched(store.beginFetch(), pendingFixture([first, second], true));
    expect(store.snapshot().pending).toEqual(pendingFixture([first, second], true));
    expect(listener).toHaveBeenCalledTimes(1);
    // The same snapshot until something changes, as useSyncExternalStore needs.
    expect(store.snapshot()).toBe(store.snapshot());
  });

  it('shows an acknowledgement in progress, then drops the announcement once it’s recorded', () => {
    const store = createAnnouncementsStore();
    store.fetched(store.beginFetch(), pendingFixture([first, second]));
    expect(store.beginAcknowledging(first.id)).toBe(true);
    // Pressed again meanwhile: nothing more is sent.
    expect(store.beginAcknowledging(first.id)).toBe(false);
    expect(store.snapshot().acknowledging.has(first.id)).toBe(true);
    expect(store.snapshot().pending?.items).toEqual([first, second]);
    store.acknowledged(first.id);
    expect(store.snapshot().acknowledging.has(first.id)).toBe(false);
    expect(store.snapshot().pending?.items).toEqual([second]);
  });

  it('keeps the announcement when acknowledging failed', () => {
    const store = createAnnouncementsStore();
    store.fetched(store.beginFetch(), pendingFixture([first]));
    store.beginAcknowledging(first.id);
    store.acknowledgeFailed(first.id);
    expect(store.snapshot().acknowledging.size).toBe(0);
    expect(store.snapshot().pending?.items).toEqual([first]);
    expect(store.beginAcknowledging(first.id)).toBe(true);
  });

  it('ignores a check that began before an acknowledgement was recorded, which would bring it back', () => {
    const store = createAnnouncementsStore();
    store.fetched(store.beginFetch(), pendingFixture([first, second]));
    const early = store.beginFetch();
    store.beginAcknowledging(first.id);
    store.acknowledged(first.id);
    store.fetched(early, pendingFixture([first, second]));
    expect(store.snapshot().pending?.items).toEqual([second]);
    store.fetched(store.beginFetch(), pendingFixture([second]));
    expect(store.snapshot().pending?.items).toEqual([second]);
  });

  it('learns the company group from announcements, or from being told', () => {
    const store = createAnnouncementsStore();
    store.fetched(store.beginFetch(), pendingFixture([], true));
    expect(store.snapshot().companyGroupId).toBeNull();
    store.learnCompanyGroup('g-told');
    expect(store.snapshot().companyGroupId).toBe('g-told');
    store.fetched(store.beginFetch(), pendingFixture([first], true));
    expect(store.snapshot().companyGroupId).toBe(COMPANY_GROUP.id);
  });

  it('asks for the pending list again when invalidated, and forgets everything on sign-out', () => {
    const store = createAnnouncementsStore();
    const invalidated = vi.fn();
    const stop = store.onInvalidate(invalidated);
    store.invalidate();
    expect(invalidated).toHaveBeenCalledTimes(1);
    stop();
    store.invalidate();
    expect(invalidated).toHaveBeenCalledTimes(1);

    const token = store.beginFetch();
    store.learnCompanyGroup('g-1');
    store.beginAcknowledging(first.id);
    store.clear();
    expect(store.snapshot()).toEqual({ pending: null, acknowledging: new Set(), companyGroupId: null });
    // A check from before signing out was someone else's.
    store.fetched(token, pendingFixture([first]));
    expect(store.snapshot().pending).toBeNull();
  });
});

describe('bannerOf', () => {
  it('maps an announcement to the native banner’s props', () => {
    const announcement = announcementFixture(1, { requiresAcknowledgement: false, viewer: { canAcknowledge: false } });
    const now = Date.parse(announcement.publishedAt) + 5 * MINUTE_MS;
    expect(bannerOf(announcement, now)).toEqual({
      title: announcement.title,
      authorName: MAYA.displayName,
      groupName: COMPANY_GROUP.name,
      time: '5 minutes ago',
      excerpt: announcement.excerpt,
      requiresAcknowledgement: false,
      canAcknowledge: false,
    });
  });

  it('shows no time it can’t read', () => {
    expect(bannerOf(announcementFixture(1, { publishedAt: 'soon' }), 0).time).toBe('');
  });
});

describe('acknowledging failures', () => {
  const acknowledging = announcementFixture(1);
  const dismissing = announcementFixture(2, { requiresAcknowledgement: false });

  it('counts an ended, unpublished or deleted announcement as gone anyway', () => {
    expect(isGoneAnyway(http(404, 'not_found'))).toBe(true);
    expect(isGoneAnyway(http(404))).toBe(true);
    expect(isGoneAnyway(http(409, 'announcement_ended'))).toBe(true);
    expect(isGoneAnyway(http(403, 'forbidden'))).toBe(false);
    expect(isGoneAnyway({ kind: 'network' })).toBe(false);
    // Also said on a 404, for one that was unpublished or whose post was deleted.
    expect(ACKNOWLEDGE_GONE_MESSAGE).toBe('That announcement is no longer live.');
  });

  it('says what wasn’t done, and why', () => {
    expect(acknowledgeFailureDialog(acknowledging, { kind: 'network' })).toEqual({
      title: 'The announcement wasn’t acknowledged',
      message: 'Can\'t reach the server. Check your connection, then try again.',
    });
    expect(acknowledgeFailureDialog(dismissing, http(403, 'forbidden'))).toEqual({
      title: 'The announcement wasn’t dismissed',
      message: 'You can’t acknowledge your own announcement.',
    });
  });

  it('says nothing once the session has ended: sign-in is showing', () => {
    expect(acknowledgeFailureDialog(acknowledging, http(401, 'unauthorized'))).toBeNull();
  });
});

describe('who may publish', () => {
  const post = (overrides: Partial<Post> = {}): Post => ({
    id: 'p-1',
    group: COMPANY_GROUP,
    author: MAYA,
    body: 'We move offices on Monday.',
    createdAt: '2027-01-01T09:00:00Z',
    editedAt: null,
    pinned: false,
    ...postPlaceholders(),
    viewer: postViewer({ canEdit: true, canDelete: true }),
    ...overrides,
  });
  const snapshot = { pending: pendingFixture([], true), acknowledging: new Set<string>(), companyGroupId: COMPANY_GROUP.id };

  it('offers it on the reader’s own posts in the company group, when the server says they may publish', () => {
    expect(mayPublishAnnouncement(post(), MAYA.id, snapshot)).toBe(true);
  });

  it('not on someone else’s posts, posts elsewhere, or without the server’s say-so', () => {
    expect(mayPublishAnnouncement(post(), 'u-other', snapshot)).toBe(false);
    expect(mayPublishAnnouncement(post(), null, snapshot)).toBe(false);
    expect(mayPublishAnnouncement(post({ group: { id: 'g-design', name: 'Design', privacy: 'open' } }), MAYA.id, snapshot)).toBe(false);
    expect(mayPublishAnnouncement(post(), MAYA.id, { ...snapshot, pending: pendingFixture([], false) })).toBe(false);
    expect(mayPublishAnnouncement(post(), MAYA.id, { ...snapshot, pending: null })).toBe(false);
    // Until the company group is known, nothing is offered rather than something that would fail.
    expect(mayPublishAnnouncement(post(), MAYA.id, { ...snapshot, companyGroupId: null })).toBe(false);
  });
});

describe('the list of announcements in Me', () => {
  it('is offered to readers the server lets publish, the organisation’s owners and admins', () => {
    const snapshot = (pending: ReturnType<typeof pendingFixture> | null) => ({ pending, acknowledging: new Set<string>(), companyGroupId: null });
    expect(mayListAnnouncements(snapshot(pendingFixture([], true)))).toBe(true);
    expect(mayListAnnouncements(snapshot(pendingFixture([announcementFixture(1)], false)))).toBe(false);
    // Before Home has heard from the server.
    expect(mayListAnnouncements(snapshot(null))).toBe(false);
  });
});

describe('the publish form', () => {
  it('checks the title with the shared rules, and sends it trimmed', () => {
    expect(validatePublish({ title: '  ', requiresAcknowledgement: true })).toEqual({ title: 'Enter a title.' });
    expect(validatePublish({ title: 'Office move', requiresAcknowledgement: true })).toEqual({});
    expect(publishRequest('p-1', { title: '  Office move ', requiresAcknowledgement: false })).toEqual({
      postId: 'p-1',
      title: 'Office move',
      requiresAcknowledgement: false,
    });
  });

  it('puts the server’s title errors on the field', () => {
    const error = http(422, 'validation_failed', { fieldErrors: [{ field: 'title', message: 'Remove line breaks and other control characters.' }] });
    expect(publishFailure(error)).toEqual({ kind: 'failed', fieldErrors: { title: 'Remove line breaks and other control characters.' }, alert: null });
  });

  it('explains each refusal, as the web does', () => {
    expect(publishFailure(http(409, 'announcement_exists')).alert).toEqual({
      title: 'This post is already an announcement',
      detail: 'To publish it again, unpublish the current one first.',
    });
    expect(publishFailure(http(409, 'announcement_limit')).alert).toEqual({
      title: 'There are already 3 live announcements',
      detail: 'End one before publishing another.',
    });
    expect(publishFailure(http(429, 'rate_limited', { retryAfterSeconds: 120 })).alert).toEqual({
      title: 'You can publish 10 announcements an hour',
      detail: 'Try again in 2 minutes.',
    });
    expect(publishFailure(http(403, 'forbidden')).alert).toEqual({
      title: 'You can’t make this post an announcement',
      detail: 'Only your organisation’s owners and admins can make announcements, from their own posts in the company group.',
    });
    expect(publishFailure(http(404, 'not_found')).alert).toEqual({ title: 'This post isn’t available any more', detail: 'It may have been deleted.' });
    expect(publishFailure({ kind: 'timeout' }).alert?.title).toBe('The server is taking too long to answer');
  });
});

describe('the report', () => {
  const live = authorsAnnouncementFixture(1);
  const dismissable = authorsAnnouncementFixture(2, { requiresAcknowledgement: false, report: { audience: 1200, acknowledged: 1200 } });

  it('counts who has acknowledged it (or dismissed it) out of its audience', () => {
    expect(reportSummary(live, live.report!)).toBe('12 of 40 acknowledged');
    expect(reportSummary(dismissable, dismissable.report!)).toBe('1,200 of 1,200 dismissed');
  });

  it('measures who has acknowledged it (or dismissed it) out of its audience, with the value in words', () => {
    expect(reportMeter(live, live.report!)).toEqual({ label: 'Acknowledged', value: 12, maxValue: 40, valueLabel: '12 of 40' });
    expect(reportMeter(dismissable, dismissable.report!)).toEqual({ label: 'Dismissed', value: 1200, maxValue: 1200, valueLabel: '1,200 of 1,200' });
    // Nobody in its audience yet: an empty bar, not a division by zero.
    expect(reportMeter(live, { audience: 0, acknowledged: 0 })).toEqual({ label: 'Acknowledged', value: 0, maxValue: 1, valueLabel: '0 of 0' });
  });

  it('has a segment for who has and who hasn’t, with their counts', () => {
    expect(reportSegments(live, live.report!)).toEqual([
      { value: 'acknowledged', label: 'Acknowledged (12)', accessibilityLabel: 'Acknowledged, 12 people' },
      { value: 'pending', label: 'Not yet (28)', accessibilityLabel: 'Not yet, 28 people' },
    ]);
    expect(reportSegments(dismissable, { audience: 1, acknowledged: 3 })[1]).toEqual({ value: 'pending', label: 'Not yet (0)', accessibilityLabel: 'Not yet, 0 people' });
    expect(reportSegments(live, { audience: 2, acknowledged: 1 })[0]!.accessibilityLabel).toBe('Acknowledged, 1 person');
  });

  it('says why a list is empty', () => {
    expect(reportEmptyState(live, live.report!, 'acknowledged')).toEqual({
      title: 'Nobody has acknowledged it yet',
      description: 'People who have acknowledged it appear here, newest first.',
    });
    expect(reportEmptyState(live, live.report!, 'pending')).toEqual({
      title: 'Everyone has acknowledged it',
      description: 'People who haven’t acknowledged it yet appear here, by name.',
    });
    expect(reportEmptyState(dismissable, { audience: 0, acknowledged: 0 }, 'pending')).toEqual({
      title: 'Nobody else is in its audience yet',
      description: 'Its audience is everyone in the company group but its author.',
    });
  });

  it('opens the report for those who may see it, and the post for everyone else', () => {
    expect(announcementDestination(live)).toEqual({ pathname: '/announcements/[id]', params: { id: live.id } });
    expect(announcementDestination(announcementFixture(3))).toEqual({ pathname: '/posts/[id]', params: { id: 'p-3' } });
  });

  it('words who published it, where and when', () => {
    const now = Date.parse(live.publishedAt) + 2 * 60 * MINUTE_MS;
    expect(announcementMeta(live, now)).toBe('Maya Lindqvist · Everyone · 2 hours ago');
  });
});

describe('ending and unpublishing failures', () => {
  it('says what wasn’t done, and that a missing one may be gone', () => {
    expect(actionFailureDialog('The announcement wasn’t ended', http(404, 'not_found'))).toEqual({
      title: 'The announcement wasn’t ended',
      message: 'It may have been unpublished, or its post deleted.',
    });
    expect(actionFailureDialog('The announcement wasn’t unpublished', http(403, 'forbidden'))).toEqual({
      title: 'The announcement wasn’t unpublished',
      message: 'You don\'t have permission to do that. Ask an administrator if you need access.',
    });
    expect(actionFailureDialog('The announcement wasn’t ended', http(401, 'unauthorized'))).toBeNull();
  });
});
