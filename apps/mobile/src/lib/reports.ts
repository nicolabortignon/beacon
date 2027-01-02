// Reporting a post or a comment (Eltanin): the request, the hook the report sheet sends it with, and
// the sheet's rules and words. The request is compiled against the server's OpenAPI contract
// (./contract.ts), as the other API modules are, and its report parsed strictly. Reporting again
// while your report is open isn't an error: the server answers 200 with the report already made, and
// the sheet says so. Notes follow the server's rules (`checkReportNote` in @beacon/core), so it
// refuses nothing the sheet allowed. Copy is British English.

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
import { useCallback, useEffect, useRef, useState } from 'react';
import { isRecord, type ApiClient, type ApiError, type ApiResult } from './api';
import type { RequestJson, ResponseJson } from './contract';
import { failureDialog } from './messages';
import { nullableText } from './parsing';
import { useApi } from './session';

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
   * A report still on its way when the sheet goes is called off, and resolves as `aborted`.
   */
  readonly send: (request: CreateReportRequest) => Promise<ApiResult<ReportSent>>;
  readonly sending: boolean;
}

/** Reporting `target`, for the report sheet, through the session's API client. */
export function useReport(target: ReportTarget): ReportControls {
  const api = useApi();
  const [sending, setSending] = useState(false);
  const inFlight = useRef<{ readonly controller: AbortController; readonly answer: Promise<ApiResult<ReportSent>> } | null>(null);
  useEffect(() => () => inFlight.current?.controller.abort(), []);

  const latestTarget = useRef(target);
  useEffect(() => {
    latestTarget.current = target;
  });

  const send = useCallback(
    (request: CreateReportRequest) => {
      if (inFlight.current !== null) return inFlight.current.answer;
      const controller = new AbortController();
      const answer = sendReport(api, latestTarget.current, request, controller.signal).finally(() => {
        inFlight.current = null;
        setSending(false);
      });
      inFlight.current = { controller, answer };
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
