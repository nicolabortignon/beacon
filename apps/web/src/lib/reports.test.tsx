import {CLIENT_HEADER, reportPath, type ReportTarget} from '@beacon/core';
import {QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import type {ReactNode} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {conversationId, messageId} from '../test/chatFixtures';
import {commentId} from '../test/engagementFixtures';
import {member, postId, sessionFor} from '../test/fixtures';
import {mockApi, problem, reportRoutes} from '../test/mockApi';
import {reportFixture} from '../test/reportFixtures';
import {ApiProblemError} from './http';
import {createQueryClient} from './queryClient';
import {clearAccountData, sessionQueryKey} from './session';
import {reportsApi, useReport, useReportSending} from './reports';

const targets: ReportTarget[] = [
  {kind: 'post', id: postId(1)},
  {kind: 'comment', id: commentId(2)},
  {kind: 'message', conversationId: conversationId(3), id: messageId(4)}
];

describe('reportsApi.send', () => {
  it.each(targets)('sends a report about a $kind to its own address', async target => {
    const api = mockApi({routes: reportRoutes()});

    const {report, alreadyReported} = await reportsApi.send(target, {
      reason: 'harassment',
      note: 'Keeps happening'
    });

    const [request] = api.requests;
    expect(request?.method).toBe('POST');
    expect(request?.path).toBe(`/api/v1${reportPath(target)}`);
    expect(request?.headers.get(CLIENT_HEADER)).toBe('web');
    expect(request?.body).toEqual({reason: 'harassment', note: 'Keeps happening'});
    expect(report).toMatchObject({
      contentKind: target.kind,
      reason: 'harassment',
      note: 'Keeps happening'
    });
    expect(alreadyReported).toBe(false);
  });

  it('says when the report had been made already (200), with that report', async () => {
    mockApi({routes: reportRoutes()});
    const target = targets[0]!;

    const first = await reportsApi.send(target, {reason: 'spam'});
    const again = await reportsApi.send(target, {reason: 'hate', note: 'Another go'});

    expect(first.alreadyReported).toBe(false);
    expect(again).toEqual({report: first.report, alreadyReported: true});
  });

  it('passes the server’s refusals through', async () => {
    mockApi({
      routes: {
        'POST /api/v1/posts/:id/report': () => problem(404, 'not_found'),
        'POST /api/v1/comments/:id/report': () =>
          problem(429, 'rate_limited', {}, {'Retry-After': '600'})
      }
    });

    const gone = await reportsApi.send(targets[0]!, {reason: 'spam'}).catch(error => error);
    const limited = await reportsApi.send(targets[1]!, {reason: 'spam'}).catch(error => error);

    expect(gone).toBeInstanceOf(ApiProblemError);
    expect((gone as ApiProblemError).code).toBe('not_found');
    expect((limited as ApiProblemError).code).toBe('rate_limited');
    expect((limited as ApiProblemError).retryAfterSeconds).toBe(600);
  });
});

describe('useReport', () => {
  it('is a mutation resolving with the report and whether it was already made', async () => {
    const report = reportFixture(1, {contentKind: 'comment'});
    mockApi({
      routes: {'POST /api/v1/comments/:id/report': () => Response.json(report, {status: 201})}
    });
    const queryClient = createQueryClient({maxRetries: 0});
    const wrapper = ({children}: {children: ReactNode}) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const {result} = renderHook(() => useReport(targets[1]!), {wrapper});

    let outcome: Awaited<ReturnType<typeof result.current.mutateAsync>> | undefined;
    await act(async () => {
      outcome = await result.current.mutateAsync({reason: 'spam'});
    });

    expect(outcome).toEqual({report, alreadyReported: false});
  });

  it('says what became of a report once the component that sent it has gone', async () => {
    let answer: () => void = () => {};
    const late = new Promise<void>(resolve => {
      answer = resolve;
    });
    const report = reportFixture(1);
    mockApi({
      routes: {
        'POST /api/v1/posts/:id/report': async () => {
          await late;
          return Response.json(report, {status: 201});
        }
      }
    });
    const queryClient = createQueryClient({maxRetries: 0});
    const wrapper = ({children}: {children: ReactNode}) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const onSuccess = vi.fn();
    const sender = renderHook(() => useReport(targets[0]!, {onSuccess}), {wrapper});
    const elsewhere = renderHook(() => useReportSending(targets[0]!), {wrapper});
    const otherItem = renderHook(() => useReportSending(targets[1]!), {wrapper});

    act(() => sender.result.current.mutate({reason: 'spam'}));
    await waitFor(() => expect(elsewhere.result.current).toBe(true));
    expect(otherItem.result.current).toBe(false);
    sender.unmount();
    answer();

    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith({report, alreadyReported: false}));
    await waitFor(() => expect(elsewhere.result.current).toBe(false));
  });

  it('says nothing about a report answered after the reader signed out', async () => {
    let answer: () => void = () => {};
    const late = new Promise<void>(resolve => {
      answer = resolve;
    });
    mockApi({
      routes: {
        'POST /api/v1/posts/:id/report': async () => {
          await late;
          return Response.json(reportFixture(1), {status: 201});
        }
      }
    });
    const queryClient = createQueryClient({maxRetries: 0});
    queryClient.setQueryData(sessionQueryKey, sessionFor(member));
    const wrapper = ({children}: {children: ReactNode}) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const onSuccess = vi.fn();
    const onError = vi.fn();
    const sending = renderHook(() => useReportSending(targets[0]!), {wrapper});
    const {result} = renderHook(() => useReport(targets[0]!, {onSuccess, onError}), {wrapper});

    act(() => result.current.mutate({reason: 'spam'}));
    await waitFor(() => expect(sending.result.current).toBe(true));
    // Signing out forgets the session (useSignOut), and the next person may sign in here.
    clearAccountData(queryClient);
    answer();

    await waitFor(() => expect(sending.result.current).toBe(false));
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});
