import type {CreateReportRequest, Report, ReportTarget, SessionResponse} from '@beacon/core';
import {useIsMutating, useMutation, useQueryClient} from '@tanstack/react-query';
import {api, contractResponse} from './api';
import {sessionQueryKey} from './session';

/** What sending a report came to: the report, and whether it had been made already. */
export interface ReportOutcome {
  report: Report;
  /**
   * The reader had reported this already and the report is still open: the server answered `200`
   * with that report, unchanged, instead of `201` with a new one.
   */
  alreadyReported: boolean;
}

/**
 * Reporting a post, a comment or a chat message to its moderators (Eltanin). The typed client
 * names the same three paths as core's `reportPath`.
 */
export const reportsApi = {
  send: async (target: ReportTarget, body: CreateReportRequest): Promise<ReportOutcome> => {
    const {data, status} = await contractResponse(post(target, body));
    return {report: data, alreadyReported: status === 200};
  }
};

function post(target: ReportTarget, body: CreateReportRequest) {
  switch (target.kind) {
    case 'post':
      return api.POST('/api/v1/posts/{id}/report', {params: {path: {id: target.id}}, body});
    case 'comment':
      return api.POST('/api/v1/comments/{id}/report', {params: {path: {id: target.id}}, body});
    case 'message':
      return api.POST('/api/v1/conversations/{id}/messages/{messageId}/report', {
        params: {path: {id: target.conversationId, messageId: target.id}},
        body
      });
  }
}

/** Mutation keys: a report about one item, so anything can tell one is on its way. */
export const reportKeys = {
  about: (target: ReportTarget) => ['report', target.kind, target.id] as const
};

/** What became of a report, for `useReport`. */
export interface ReportCallbacks {
  onSuccess?: (outcome: ReportOutcome) => void;
  onError?: (error: unknown) => void;
}

/**
 * Sends a report about `target`. Nothing cached changes: only moderators see reports. The
 * callbacks are the mutation's own, so they run even if the component that sent it has gone
 * (unlike those given to `mutate`, which TanStack Query drops then), but not once the person who
 * sent it has signed out: nothing said to one person is shown to the next.
 */
export function useReport(target: ReportTarget, {onSuccess, onError}: ReportCallbacks = {}) {
  const queryClient = useQueryClient();
  const signedInAs = () => queryClient.getQueryData<SessionResponse>(sessionQueryKey)?.user.id;
  const stillSignedIn = (context: {sender: string | undefined} | undefined) =>
    context !== undefined && context.sender === signedInAs();
  return useMutation({
    mutationKey: reportKeys.about(target),
    mutationFn: (body: CreateReportRequest) => reportsApi.send(target, body),
    onMutate: () => ({sender: signedInAs()}),
    onSuccess: (outcome, _body, context) => {
      if (stillSignedIn(context)) onSuccess?.(outcome);
    },
    onError: (error, _body, context) => {
      if (stillSignedIn(context)) onError?.(error);
    }
  });
}

/** Whether a report about `target` is on its way, from wherever it was sent. */
export function useReportSending(target: ReportTarget): boolean {
  return useIsMutating({mutationKey: reportKeys.about(target)}) > 0;
}
