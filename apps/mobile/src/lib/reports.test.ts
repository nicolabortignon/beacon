// @vitest-environment jsdom
// Reporting a post or a comment: the request against a stand-in server (its path per target, a new
// report against one already made, errors passed through), the hook the sheet sends it with, the
// sheet's rules and words, and what its host tells once a report has finished, with the kit's
// toasts as a stand-in.

import type { Report } from '@beacon/core';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeServer } from '../test/fakeServer';
import type { ApiClient, ApiError } from './api';
import {
  REPORT_COPY,
  checkReport,
  mayReport,
  noteDescription,
  reportFailure,
  reportSentToast,
  reportSheetTitle,
  reportToast,
  sendReport,
  useReport,
  useReportOutcomes,
} from './reports';

const session = vi.hoisted(() => ({ api: null as ApiClient | null }));
vi.mock('./session', () => ({ useApi: () => session.api }));
const kit = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('@beacon/ui-native', () => ({ useShowToast: () => kit.showToast }));

const report = (overrides: Partial<Report> = {}): Report => ({
  id: 'r-1',
  contentKind: 'post',
  reason: 'spam',
  note: null,
  createdAt: '2027-01-02T09:00:00Z',
  status: 'open',
  ...overrides,
});

const httpError = (status: number, code: Extract<ApiError, { kind: 'http' }>['code'], extra: Partial<Extract<ApiError, { kind: 'http' }>> = {}): ApiError => ({
  kind: 'http',
  status,
  code,
  title: null,
  detail: null,
  fieldErrors: [],
  retryAfterSeconds: null,
  ...extra,
});

afterEach(() => {
  cleanup();
  session.api = null;
  vi.clearAllMocks();
});

describe('sendReport', () => {
  it('posts the reason and note to the post’s or the comment’s report path, percent-encoded', async () => {
    const { api, requests } = fakeServer();
    void sendReport(api, { kind: 'post', id: 'p 1' }, { reason: 'spam', note: 'It links to a scam.' });
    void sendReport(api, { kind: 'comment', id: 'c/2' }, { reason: 'hate' });
    expect(requests.map(({ method, path, body }) => ({ method, path, body }))).toEqual([
      { method: 'POST', path: '/api/v1/posts/p%201/report', body: { reason: 'spam', note: 'It links to a scam.' } },
      { method: 'POST', path: '/api/v1/comments/c%2F2/report', body: { reason: 'hate', note: null } },
    ]);
  });

  it('tells a new report (201) from one already made and still open (200)', async () => {
    const { api, requests } = fakeServer();
    const created = sendReport(api, { kind: 'post', id: 'p-1' }, { reason: 'spam' });
    const repeated = sendReport(api, { kind: 'post', id: 'p-1' }, { reason: 'other', note: 'Again' });
    await requests[0]!.answer(201, report());
    await requests[1]!.answer(200, report({ note: 'First time' }));
    expect(await created).toEqual({ ok: true, data: { report: report(), alreadyReported: false } });
    // The report already made comes back as it was, not as asked for the second time.
    expect(await repeated).toEqual({ ok: true, data: { report: report({ note: 'First time' }), alreadyReported: true } });
  });

  it('passes errors through, and calls a malformed report an unexpected answer', async () => {
    const { api, requests } = fakeServer();
    const gone = sendReport(api, { kind: 'comment', id: 'c-1' }, { reason: 'spam' });
    const limited = sendReport(api, { kind: 'post', id: 'p-1' }, { reason: 'spam' });
    const malformed = sendReport(api, { kind: 'post', id: 'p-1' }, { reason: 'spam' });
    await requests[0]!.answer(404, { code: 'not_found', title: 'Not found' });
    await requests[1]!.answer(429, { code: 'rate_limited', title: 'Too many requests' });
    await requests[2]!.answer(201, { ...report(), reason: 'boredom' });
    expect(await gone).toMatchObject({ ok: false, error: { kind: 'http', status: 404, code: 'not_found' } });
    expect(await limited).toMatchObject({ ok: false, error: { kind: 'http', status: 429, code: 'rate_limited' } });
    expect(await malformed).toEqual({ ok: false, error: { kind: 'invalid-response', status: 201 } });
  });
});

describe('useReport', () => {
  it('is sending until the server answers, then resolves with what became of the report', async () => {
    const server = fakeServer();
    session.api = server.api;
    const hook = renderHook(() => useReport({ kind: 'post', id: 'p-1' }));
    expect(hook.result.current.sending).toBe(false);
    let sent: ReturnType<typeof hook.result.current.send> | undefined;
    act(() => {
      sent = hook.result.current.send({ reason: 'violence', note: null });
    });
    expect(hook.result.current.sending).toBe(true);
    expect(server.to('/posts/p-1/report')).toHaveLength(1);
    await server.requests[0]!.answer(200, report({ reason: 'violence' }));
    expect(await sent).toEqual({ ok: true, data: { report: report({ reason: 'violence' }), alreadyReported: true } });
    expect(hook.result.current.sending).toBe(false);
  });

  it('sends one report at a time: a second press while sending gets the same answer', async () => {
    const server = fakeServer();
    session.api = server.api;
    const hook = renderHook(() => useReport({ kind: 'comment', id: 'c-1' }));
    let first: ReturnType<typeof hook.result.current.send> | undefined;
    let second: ReturnType<typeof hook.result.current.send> | undefined;
    act(() => {
      first = hook.result.current.send({ reason: 'spam' });
      second = hook.result.current.send({ reason: 'spam' });
    });
    expect(server.requests).toHaveLength(1);
    await server.requests[0]!.answer(201, report({ contentKind: 'comment' }));
    expect(await second).toEqual(await first);
  });

  it('lets a report on its way finish when the sheet goes, as the server may have it already', async () => {
    const server = fakeServer();
    session.api = server.api;
    const hook = renderHook(() => useReport({ kind: 'post', id: 'p-1' }));
    let sent: ReturnType<typeof hook.result.current.send> | undefined;
    act(() => {
      sent = hook.result.current.send({ reason: 'spam' });
    });
    hook.unmount();
    expect(server.requests[0]!.signal.aborted).toBe(false);
    await server.requests[0]!.answer(201, report());
    expect(await sent).toEqual({ ok: true, data: { report: report(), alreadyReported: false } });
  });

  it('calls off a report on its way when the session ends', async () => {
    const server = fakeServer();
    session.api = server.api;
    const sessionEnds = new AbortController();
    const hook = renderHook(() => useReport({ kind: 'post', id: 'p-1' }, sessionEnds.signal));
    let sent: ReturnType<typeof hook.result.current.send> | undefined;
    act(() => {
      sent = hook.result.current.send({ reason: 'spam' });
    });
    hook.unmount();
    sessionEnds.abort();
    expect(server.requests[0]!.signal.aborted).toBe(true);
    expect(await sent).toEqual({ ok: false, error: { kind: 'aborted' } });
  });
});

describe('reportToast', () => {
  it('confirms a report that went through, as once the sheet has gone', () => {
    expect(reportToast({ ok: true, data: { report: report(), alreadyReported: false } })).toEqual({ variant: 'positive', message: 'Report sent' });
    expect(reportToast({ ok: true, data: { report: report(), alreadyReported: true } })).toEqual({ variant: 'neutral', message: 'You’ve already reported this' });
  });

  it('says a report wasn’t sent, and why, in the app’s words for a failed action', () => {
    const failed = (error: ApiError) => reportToast({ ok: false, error });
    expect(failed(httpError(404, 'not_found'))).toEqual({ variant: 'negative', message: 'The report wasn’t sent. This is no longer available.' });
    expect(failed(httpError(429, 'rate_limited', { retryAfterSeconds: 90 }))).toEqual({
      variant: 'negative',
      message: 'The report wasn’t sent. Too many attempts. Try again in 2 minutes.',
    });
    expect(failed({ kind: 'network' })).toEqual({ variant: 'negative', message: "The report wasn’t sent. Can't reach the server. Check your connection, then try again." });
    // With the sheet gone, a field's problem is the reason.
    const refused = httpError(422, 'validation_failed', { fieldErrors: [{ field: 'note', message: 'Use at most 500 characters.' }] });
    expect(failed(refused)).toEqual({ variant: 'negative', message: 'The report wasn’t sent. Use at most 500 characters.' });
  });

  it('says nothing when the report was called off or the session ended', () => {
    expect(reportToast({ ok: false, error: { kind: 'aborted' } })).toBeNull();
    expect(reportToast({ ok: false, error: httpError(401, 'unauthorized') })).toBeNull();
  });
});

describe('useReportOutcomes', () => {
  const sent = { ok: true, data: { report: report(), alreadyReported: false } } as const;
  const gone = { ok: false, error: httpError(404, 'not_found') } as const;

  const renderOutcomes = (initial: { signedIn: boolean; trayUp: boolean }) =>
    renderHook((props: { signedIn: boolean; trayUp: boolean }) => useReportOutcomes(props), { initialProps: initial });

  it('tells how a report went at once when no tray is up', () => {
    const hook = renderOutcomes({ signedIn: true, trayUp: false });
    act(() => hook.result.current.finished(gone));
    expect(kit.showToast).toHaveBeenCalledWith('negative', 'The report wasn’t sent. This is no longer available.');
  });

  it('waits until the tray has gone, as a toast can’t show over it, then tells each in turn', () => {
    const hook = renderOutcomes({ signedIn: true, trayUp: true });
    act(() => {
      hook.result.current.finished(gone);
      hook.result.current.finished(sent);
    });
    expect(kit.showToast).not.toHaveBeenCalled();
    hook.rerender({ signedIn: true, trayUp: false });
    expect(kit.showToast.mock.calls).toEqual([
      ['negative', 'The report wasn’t sent. This is no longer available.'],
      ['positive', 'Report sent'],
    ]);
  });

  it('tells an answer once, though two presses of Report waited for it', () => {
    const hook = renderOutcomes({ signedIn: true, trayUp: false });
    act(() => {
      hook.result.current.finished(gone);
      hook.result.current.finished(gone);
      // As the host passes on a report sent from the sheet: the same answer, wrapped afresh.
      hook.result.current.finished({ ok: true, data: sent.data });
      hook.result.current.finished({ ok: true, data: sent.data });
    });
    expect(kit.showToast.mock.calls).toEqual([
      ['negative', 'The report wasn’t sent. This is no longer available.'],
      ['positive', 'Report sent'],
    ]);
  });

  it('calls off reports on their way when the session ends, and tells nothing after', () => {
    const hook = renderOutcomes({ signedIn: true, trayUp: true });
    const { signal } = hook.result.current;
    expect(signal?.aborted).toBe(false);
    act(() => hook.result.current.finished(sent));
    hook.rerender({ signedIn: false, trayUp: true });
    expect(signal?.aborted).toBe(true);
    act(() => hook.result.current.finished(gone));
    hook.rerender({ signedIn: false, trayUp: false });
    expect(kit.showToast).not.toHaveBeenCalled();
    // The next session's reports start afresh.
    hook.rerender({ signedIn: true, trayUp: false });
    expect(hook.result.current.signal?.aborted).toBe(false);
    expect(hook.result.current.signal).not.toBe(signal);
  });
});

describe('mayReport', () => {
  it('offers reporting what others wrote, never your own', () => {
    expect(mayReport({ authorId: 'u-ada' }, 'u-me')).toBe(true);
    expect(mayReport({ authorId: 'u-me' }, 'u-me')).toBe(false);
  });

  it('waits until the app knows who you are', () => {
    expect(mayReport({ authorId: 'u-ada' }, null)).toBe(false);
  });
});

describe('checkReport', () => {
  it('asks for a reason', () => {
    expect(checkReport({ reason: null, note: '' })).toEqual({ ok: false, reasonError: 'Choose a reason.', noteError: null });
  });

  it('refuses a note the server would, in checkReportNote’s words', () => {
    expect(checkReport({ reason: 'spam', note: 'x'.repeat(501) })).toEqual({ ok: false, reasonError: null, noteError: 'Use at most 500 characters.' });
    expect(checkReport({ reason: 'spam', note: 'Fine \u202Eenif' })).toEqual({
      ok: false,
      reasonError: null,
      noteError: 'Remove characters that change the direction of text.',
    });
    expect(checkReport({ reason: null, note: 'x'.repeat(501) })).toEqual({ ok: false, reasonError: 'Choose a reason.', noteError: 'Use at most 500 characters.' });
  });

  it('sends the note as the server keeps it: trimmed, and blank is none', () => {
    expect(checkReport({ reason: 'misinformation', note: '  Says the office is closed.\r\n' })).toEqual({
      ok: true,
      request: { reason: 'misinformation', note: 'Says the office is closed.' },
    });
    expect(checkReport({ reason: 'other', note: '   ' })).toEqual({ ok: true, request: { reason: 'other', note: null } });
    expect(checkReport({ reason: 'spam', note: 'x'.repeat(500) })).toMatchObject({ ok: true });
  });
});

describe('the report sheet’s words', () => {
  it('says who sees a report, as the web’s dialog does', () => {
    expect(REPORT_COPY.intro).toBe('The moderators will see your report and who sent it. The author won’t know it was you.');
  });

  it('names what is being reported in its title', () => {
    expect(reportSheetTitle('post')).toBe('Report this post?');
    expect(reportSheetTitle('comment')).toBe('Report this comment?');
  });

  it('gives the note’s limit, then how much is left near it', () => {
    expect(noteDescription('')).toBe('Up to 500 characters.');
    expect(noteDescription('x'.repeat(399))).toBe('Up to 500 characters.');
    expect(noteDescription('x'.repeat(400))).toBe('100 characters left');
    expect(noteDescription(`  ${'x'.repeat(499)}  `)).toBe('1 character left');
    expect(noteDescription('x'.repeat(500))).toBe('0 characters left');
  });

  it('confirms a new report, and says so when it had been reported already', () => {
    expect(reportSentToast({ report: report(), alreadyReported: false })).toEqual({ variant: 'positive', message: 'Report sent' });
    expect(reportSentToast({ report: report(), alreadyReported: true })).toEqual({ variant: 'neutral', message: 'You’ve already reported this' });
  });
});

describe('reportFailure', () => {
  const alert = (detail: string) => ({ alert: { title: 'The report wasn’t sent', detail }, reasonError: null, noteError: null });

  it('says when the post or comment has gone', () => {
    expect(reportFailure(httpError(404, 'not_found'))).toEqual(alert('This is no longer available.'));
  });

  it('uses the app’s rate-limit words, with when to try again', () => {
    expect(reportFailure(httpError(429, 'rate_limited', { retryAfterSeconds: 90 }))).toEqual(alert('Too many attempts. Try again in 2 minutes.'));
    expect(reportFailure(httpError(429, null))).toEqual(alert('Too many attempts. Wait a moment, then try again.'));
  });

  it('uses the shared error words otherwise', () => {
    expect(reportFailure({ kind: 'network' })).toEqual(alert("Can't reach the server. Check your connection, then try again."));
    expect(reportFailure(httpError(503, null))).toEqual(alert("The server isn't available right now. Try again in a few minutes."));
  });

  it('puts the server’s field problems on the fields', () => {
    const refused = httpError(422, 'validation_failed', { fieldErrors: [{ field: 'note', message: 'Use at most 500 characters.' }] });
    expect(reportFailure(refused)).toEqual({ alert: null, reasonError: null, noteError: 'Use at most 500 characters.' });
    const unnamed = httpError(422, 'validation_failed', { fieldErrors: [{ field: 'body', message: 'Unknown field.' }] });
    expect(reportFailure(unnamed)).toEqual(alert('Some details need changing. Check the highlighted fields, then try again.'));
  });

  it('says nothing when the session ended or the sheet was closed', () => {
    expect(reportFailure(httpError(401, 'unauthorized'))).toBeNull();
    expect(reportFailure({ kind: 'aborted' })).toBeNull();
  });
});
