// Reporting a post or a comment (Eltanin): the request, the hook the report sheet sends it with, the
// sheet's rules and words, and what its host tells once a report has finished. The request is
// compiled against the server's OpenAPI contract (./contract.ts), as the other API modules are, and
// its report parsed strictly. Reporting again while your report is open isn't an error: the server
// answers 200 with the report already made, and the sheet says so. Notes follow the server's rules
// (`checkReportNote` in @beacon/core), so it refuses nothing the sheet allowed. Copy is British
// English.

import {
  MODERATION_LIMITS,
  REPORT_REASONS,
  canReport,
  checkReportNote,
  reportPath,
  type CaseStatus,
  type CreateReportRequest,
  type Report,
  type ReportReason,
  type ReportTarget,
  type ReportedContentKind,
} from '@beacon/core';
import { useShowToast } from '@beacon/ui-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { isRecord, type ApiClient, type ApiError, type ApiResult } from './api';
import type { RequestJson, ResponseJson } from './contract';
import { failureDialog } from './messages';
import { nullableText } from './parsing';
import { useApi } from './session';
import { failureText } from './toast';

/** What the post and the comment report endpoints both take, and answer with. */
type ReportRequest = RequestJson<'/posts/{id}/report', 'post'> & RequestJson<'/comments/{id}/report', 'post'>;
type ReportAnswer = ResponseJson<'/posts/{id}/report', 'post', 201> &
  ResponseJson<'/posts/{id}/report', 'post', 200> &
  ResponseJson<'/comments/{id}/report', 'post', 201> &
  ResponseJson<'/comments/{id}/report', 'post', 200>;

/**
 * Whether to offer "Report" on a post or a comment: only on what others wrote (`canReport`), and
 * not until the app knows who the person is.
 */
export function mayReport(content: { readonly authorId: string }, viewerId: string | null): boolean {
  return viewerId !== null && canReport(content, viewerId);
}

/** What became of a report. */
export interface ReportSent {
  readonly report: ReportAnswer;
  /** You had already reported it and that report is still open (`200`): nothing new was made. */
  readonly alreadyReported: boolean;
}

/**
 * `POST /posts/{id}/report` or `POST /comments/{id}/report`: `201` with a new report, `200` with the
 * one you already made while it's open (its reason and note, unchanged).
 */
export function sendReport(api: ApiClient, target: ReportTarget, request: CreateReportRequest, signal?: AbortSignal): Promise<ApiResult<ReportSent>> {
  const body: ReportRequest = { reason: request.reason, note: request.note ?? null };
  return api.request('POST', reportPath(target), {
    body,
    signal,
    parse: (data, status) => {
      const report = parseReport(data);
      return report === undefined ? undefined : { report, alreadyReported: status === 200 };
    },
  });
}

const CONTENT_KINDS: readonly string[] = ['post', 'comment', 'message'] satisfies ReportedContentKind[];
const CASE_STATUSES: readonly string[] = ['open', 'resolved'] satisfies CaseStatus[];
const REASONS: readonly string[] = REPORT_REASONS;

/** The reporter's own report, or undefined when any part of it is malformed. */
export function parseReport(data: unknown): Report | undefined {
  if (!isRecord(data)) return undefined;
  const { id, contentKind, reason, createdAt, status } = data;
  const note = nullableText(data.note);
  if (typeof id !== 'string' || typeof createdAt !== 'string' || note === undefined) return undefined;
  if (typeof contentKind !== 'string' || !CONTENT_KINDS.includes(contentKind)) return undefined;
  if (typeof reason !== 'string' || !REASONS.includes(reason)) return undefined;
  if (typeof status !== 'string' || !CASE_STATUSES.includes(status)) return undefined;
  return { id, contentKind: contentKind as ReportedContentKind, reason: reason as ReportReason, note, createdAt, status: status as CaseStatus };
}

export interface ReportControls {
  /**
   * Sends the report. One at a time: pressing again while it's on its way gets the same answer.
   * Closing the sheet doesn't call off a report on its way (the server may have it already): it
   * finishes, and the host tells how it went. Only the session ending does, and it resolves as
   * `aborted`.
   */
  readonly send: (request: CreateReportRequest) => Promise<ApiResult<ReportSent>>;
  readonly sending: boolean;
}

/**
 * Reporting `target`, for the report sheet, through the session's API client. `signal` is the
 * session's (`useReportOutcomes`): reports on their way are called off when it ends.
 */
export function useReport(target: ReportTarget, signal?: AbortSignal): ReportControls {
  const api = useApi();
  const [sending, setSending] = useState(false);
  const inFlight = useRef<Promise<ApiResult<ReportSent>> | null>(null);

  const latest = useRef({ target, signal });
  useEffect(() => {
    latest.current = { target, signal };
  });

  const send = useCallback(
    (request: CreateReportRequest) => {
      if (inFlight.current !== null) return inFlight.current;
      const answer = sendReport(api, latest.current.target, request, latest.current.signal).finally(() => {
        inFlight.current = null;
        setSending(false);
      });
      inFlight.current = answer;
      setSending(true);
      return answer;
    },
    [api],
  );

  return { send, sending };
}

// The sheet

export const REPORT_COPY = {
  /** Under the title, as on the web: who sees the report, and that its author doesn’t. */
  intro: 'The moderators will see your report and who sent it. The author won’t know it was you.',
  reasonLabel: 'Why are you reporting this?',
  reasonRequired: 'Choose a reason.',
  noteLabel: 'Add details (optional)',
  noteLimit: `Up to ${MODERATION_LIMITS.noteMaxLength} characters.`,
  cancel: 'Cancel',
  send: 'Report',
  sent: 'Report sent',
  alreadyReported: 'You’ve already reported this',
  notSent: 'The report wasn’t sent',
  gone: 'This is no longer available.',
} as const;

/** The sheet's title, which names what is being reported. */
export function reportSheetTitle(kind: ReportTarget['kind']): string {
  return `Report this ${kind}?`;
}

/** From this many characters left, the note's help counts down instead of giving the limit. */
const COUNT_DOWN_FROM = 100;

/** The note's help: its limit, and near it how many characters are left. */
export function noteDescription(note: string): string {
  const left = MODERATION_LIMITS.noteMaxLength - [...note.trim()].length;
  if (left > COUNT_DOWN_FROM || left < 0) return REPORT_COPY.noteLimit;
  return `${left.toLocaleString('en-GB')} ${left === 1 ? 'character' : 'characters'} left`;
}

export interface ReportDraft {
  /** Null until one is chosen. */
  readonly reason: ReportReason | null;
  readonly note: string;
}

/** Why the sheet can't send yet, field by field; each is null when that field is fine. */
export interface ReportProblems {
  readonly reasonError: string | null;
  readonly noteError: string | null;
}

/** The request to send, with the note as the server keeps it, or what to fix first. */
export function checkReport(draft: ReportDraft): { readonly ok: true; readonly request: CreateReportRequest } | ({ readonly ok: false } & ReportProblems) {
  const note = checkReportNote(draft.note);
  if (draft.reason !== null && note.ok) return { ok: true, request: { reason: draft.reason, note: note.note } };
  return { ok: false, reasonError: draft.reason === null ? REPORT_COPY.reasonRequired : null, noteError: note.ok ? null : note.message };
}

/** The toast once the sheet has gone: positive for a new report, neutral for one already made. */
export function reportSentToast(sent: ReportSent): { readonly variant: 'positive' | 'neutral'; readonly message: string } {
  return sent.alreadyReported ? { variant: 'neutral', message: REPORT_COPY.alreadyReported } : { variant: 'positive', message: REPORT_COPY.sent };
}

/** What the host tells once a report has finished. */
export interface ReportToast {
  readonly variant: 'positive' | 'neutral' | 'negative';
  readonly message: string;
}

/**
 * How a report went, as a toast once its sheet has gone (sent from it, or finished after it was
 * closed): sent, already made, or not sent and why, on one line as for any failed action (a field's
 * problem is the reason, with the field gone). Null when there's nothing to say: it was called off,
 * or the session ended (sign-in is showing).
 */
export function reportToast(result: ApiResult<ReportSent>): ReportToast | null {
  if (result.ok) return reportSentToast(result.data);
  const failure = reportFailure(result.error);
  const reason = failure === null ? null : (failure.alert?.detail ?? failure.reasonError ?? failure.noteError);
  const message = reason === null ? null : failureText({ title: REPORT_COPY.notSent, message: reason });
  return message === null ? null : { variant: 'negative', message };
}

export interface ReportOutcomes {
  /** The session's: reports on their way are called off when it ends (see `useReport`). */
  readonly signal: AbortSignal | undefined;
  /** A report finished, sent from the sheet or after it was closed: tell how it went. */
  readonly finished: (result: ApiResult<ReportSent>) => void;
}

/**
 * For the report sheet's host, which outlives each sheet: tells how each report went as a toast
 * (`reportToast`), once, at once, or once the tray has gone while one is up (on iOS a toast can't
 * show over it), in turn. When the session ends, reports on their way are called off and nothing
 * more is told, not even what was waiting.
 */
export function useReportOutcomes({ signedIn, trayUp }: { readonly signedIn: boolean; readonly trayUp: boolean }): ReportOutcomes {
  const showToast = useShowToast();
  // One signal per session, called off as the session ends.
  const [session, setSession] = useState<AbortController | null>(null);
  useEffect(() => {
    if (!signedIn) return;
    const controller = new AbortController();
    setSession(controller);
    return () => controller.abort();
  }, [signedIn]);

  const waiting = useRef<ReportToast[]>([]);
  const latest = useRef({ signedIn, trayUp });
  useEffect(() => {
    latest.current = { signedIn, trayUp };
    if (!signedIn) waiting.current = [];
    if (!signedIn || trayUp) return;
    const toasts = waiting.current;
    waiting.current = [];
    for (const toast of toasts) showToast(toast.variant, toast.message);
  }, [signedIn, trayUp, showToast]);

  // A second press of Report while a report was on its way got the same answer (`useReport`).
  const told = useRef<WeakSet<ReportSent | ApiError> | null>(null);
  const finished = useCallback(
    (result: ApiResult<ReportSent>) => {
      const answer = result.ok ? result.data : result.error;
      told.current ??= new WeakSet();
      if (told.current.has(answer)) return;
      told.current.add(answer);
      const toast = reportToast(result);
      if (toast === null || !latest.current.signedIn) return;
      if (latest.current.trayUp) waiting.current.push(toast);
      else showToast(toast.variant, toast.message);
    },
    [showToast],
  );

  return { signal: session?.signal, finished };
}

/** A failed report as the sheet shows it: an alert above the fields, or the server's words on a field. */
export interface ReportFailure extends ReportProblems {
  readonly alert: { readonly title: string; readonly detail: string } | null;
}

/**
 * What the sheet says when a report fails, in the words the app uses for any failed action: the post
 * or comment has gone (`404`), the rate limit with when to try again (`429`), or the shared words. Null
 * when there's nothing to say: the session ended (sign-in is showing), or the sheet was closed.
 */
export function reportFailure(error: ApiError): ReportFailure | null {
  if (error.kind === 'aborted') return null;
  const alert = (detail: string): ReportFailure => ({ alert: { title: REPORT_COPY.notSent, detail }, reasonError: null, noteError: null });
  if (error.kind === 'http' && error.status === 404) return alert(REPORT_COPY.gone);
  if (error.kind === 'http' && error.code === 'validation_failed') {
    const on = (field: keyof CreateReportRequest) => error.fieldErrors.find((problem) => problem.field === field)?.message ?? null;
    const problems = { reasonError: on('reason'), noteError: on('note') };
    if (problems.reasonError !== null || problems.noteError !== null) return { alert: null, ...problems };
  }
  const dialog = failureDialog(REPORT_COPY.notSent, error);
  return dialog === null ? null : alert(dialog.message);
}
