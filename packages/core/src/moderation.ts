/**
 * Reporting content and the moderation queue (Eltanin): people report a post, a comment or a chat
 * message they can see, and moderators dismiss the reports or remove the content.
 *
 * Mirrors the contract in docs/plans/2027-01-01-eltanin-moderation.md. moderation.contract.ts
 * checks that these are exactly the types generated from the server's OpenAPI contract
 * (@beacon/api). All timestamps are RFC 3339 strings; all IDs are UUIDv7 strings.
 */

import type { Page, UserSummary } from './accounts';
import type { ConversationKind } from './chat';
import type { GroupRef } from './groups';
import type { AttachmentKind } from './media';

/** Why someone reported something. */
export type ReportReason = 'spam' | 'harassment' | 'hate' | 'violence' | 'misinformation' | 'other';

/** Every reason, in the order clients list them. */
export const REPORT_REASONS: readonly ReportReason[] = [
  'spam',
  'harassment',
  'hate',
  'violence',
  'misinformation',
  'other',
];

/** Each reason's words, in sentence case: web and mobile say them the same way. */
export const REPORT_REASON_LABELS: Readonly<Record<ReportReason, string>> = {
  spam: 'Spam',
  harassment: 'Harassment or bullying',
  hate: 'Hate',
  violence: 'Violence or threats',
  misinformation: 'Misinformation',
  other: 'Something else',
};

/** A line under each reason, saying what it covers. */
const REPORT_REASON_DESCRIPTIONS: Readonly<Record<ReportReason, string>> = {
  spam: 'Advertising, scams, or the same thing posted again and again',
  harassment: 'Targeting, insulting or intimidating someone',
  hate: 'Attacking people for who they are',
  violence: 'Threatening or encouraging harm',
  misinformation: 'Presenting something false as fact',
  other: 'Tell the moderators what’s wrong in the details',
};

/**
 * The reasons as a radio group lists them. The same shape as ui-native's `RadioGroupOption` and
 * easy to map to S2 `Radio`s, so the report dialog and sheet take it as it is.
 */
export const REPORT_REASON_OPTIONS: readonly {
  readonly value: ReportReason;
  readonly label: string;
  readonly description: string;
}[] = REPORT_REASONS.map((value) => ({
  value,
  label: REPORT_REASON_LABELS[value],
  description: REPORT_REASON_DESCRIPTIONS[value],
}));

/** What kind of thing was reported. */
export type ReportedContentKind = 'post' | 'comment' | 'message';

/** `POST …/report`. */
export interface CreateReportRequest {
  reason: ReportReason;
  /**
   * At most 500 characters after trimming, plain text, without control characters or bidi
   * embeddings, overrides and isolates; blank or left out is no note. Only moderators see it.
   */
  note?: string | null;
}

/** The reporter's own report: nothing about the case or anyone else's reports. */
export interface Report {
  id: string;
  contentKind: ReportedContentKind;
  reason: ReportReason;
  note: string | null;
  createdAt: string;
  /** `open` until a moderator decides. */
  status: CaseStatus;
}

/** Which cases someone moderates. */
export type ModerationScope = 'organisation' | 'groups' | 'none';

/** `GET /moderation/overview`. */
export interface ModerationOverview {
  scope: ModerationScope;
  /** Up to 100, which stands for "99+". */
  openCases: number;
}

export type CaseStatus = 'open' | 'resolved';
export type CaseOutcome = 'removed' | 'dismissed';

/**
 * What kind of place a case's item is in. `deleted_group`: a group deleted from Admin › Groups
 * (only owners and admins see its cases until it's restored). `secret_group`: a secret group the
 * caller isn't in, unnamed; nobody gets it since Peacock (owners and admins see every group, and a
 * group's moderators are its members), kept until the apps stop reading it.
 */
export type PlaceKind = 'group' | 'secret_group' | 'deleted_group' | 'conversation';

/** Where a case's item is: a group (named only if the caller can see it), or a chat's kind. */
export interface ModerationPlace {
  kind: PlaceKind;
  /** `group`, and `deleted_group` when the caller could see the group; otherwise null. */
  group: GroupRef | null;
  /** `conversation` only: never which conversation. */
  conversationKind: ConversationKind | null;
}

/** How many of a case's reports give a reason; the most given first. */
export interface ReasonCount {
  reason: ReportReason;
  count: number;
}

/** A moderator's decision. */
export interface CaseResolution {
  outcome: CaseOutcome;
  resolvedAt: string;
  resolvedBy: UserSummary;
  note: string | null;
}

/** A case as the queue lists it. */
export interface ModerationCaseSummary {
  id: string;
  contentKind: ReportedContentKind;
  status: CaseStatus;
  place: ModerationPlace;
  /** `null` for chat messages, which show it only when opened (audited). */
  author: UserSummary | null;
  /** Plain text of the latest snapshot, at most 140 characters; render as text. */
  excerpt: string | null;
  reportCount: number;
  reasons: ReasonCount[];
  openedAt: string;
  lastReportedAt: string;
  resolution: CaseResolution | null;
}

/** An attachment as it was reported: what it was, never the file. */
export interface ReportedAttachment {
  kind: AttachmentKind;
  name: string;
  contentType: string;
  size: number;
  width: number | null;
  height: number | null;
  altText: string;
}

/** What was reported, as it was. */
export interface ContentSnapshot {
  id: string;
  takenAt: string;
  /** Beacon Markdown: parse it with `parseBeaconMarkdown`, never render it as HTML. */
  body: string;
  attachments: ReportedAttachment[];
  pollOptions: string[] | null;
  /** The content's own times. */
  createdAt: string;
  editedAt: string | null;
}

/** One report in a case. */
export interface CaseReport {
  id: string;
  reporter: UserSummary;
  reason: ReportReason;
  note: string | null;
  createdAt: string;
  snapshotId: string;
}

/** What became of a case's item. */
export type LiveState = 'visible' | 'edited' | 'deleted' | 'removed' | 'gone';

/** A case's item as it is now. Its IDs come only when the caller could open it anyway. */
export interface LiveContent {
  state: LiveState;
  editedAt: string | null;
  postId: string | null;
  commentId: string | null;
  commentParentId: string | null;
}

/** `GET /moderation/cases/{id}`: a case in full. */
export interface ModerationCase {
  id: string;
  contentKind: ReportedContentKind;
  status: CaseStatus;
  place: ModerationPlace;
  author: UserSummary;
  excerpt: string | null;
  reportCount: number;
  reasons: ReasonCount[];
  openedAt: string;
  lastReportedAt: string;
  resolution: CaseResolution | null;
  /** Oldest first: a new one each time it was reported after an edit. */
  snapshots: ContentSnapshot[];
  /** Newest first, at most 200 (`reportCount` counts them all). */
  reports: CaseReport[];
  live: LiveContent;
}

/** `GET /moderation/cases`: open cases oldest first, resolved ones most recently decided first. */
export type ModerationCasesPage = Page<ModerationCaseSummary>;

/** `POST /moderation/cases/{id}/dismiss` and `…/remove`. */
export interface ResolveCaseRequest {
  /**
   * At most 500 characters after trimming, plain text, as for reports. Moderators see it, and so
   * does whoever reads the decision's audit entry: owners and admins, the content's author
   * included when they are one. Reporters never see it.
   */
  note?: string | null;
}

export const MODERATION_LIMITS = {
  /** Longest note on a report or a decision, in characters (code points) after trimming. */
  noteMaxLength: 500,
  /** New reports a person can make in an hour. */
  reportsPerHour: 20,
  /** Decisions a moderator can make in a minute. */
  decisionsPerMinute: 60,
  /** The open count stops here; it stands for "99+". */
  maxOpenCasesCount: 100,
  /** Reports a case shows, newest first. */
  reportsShown: 200,
  /** Snapshots a case keeps. */
  snapshotsPerCase: 20,
} as const;

/** What a report is about, and so where it goes. */
export type ReportTarget =
  | { readonly kind: 'post'; readonly id: string }
  | { readonly kind: 'comment'; readonly id: string }
  | { readonly kind: 'message'; readonly conversationId: string; readonly id: string };

/**
 * The path to send a report about `target` to, under `/api/v1` and percent-encoded, as the mobile
 * app's client writes paths (`contractPath`). The web's typed client names the same three paths.
 */
export function reportPath(target: ReportTarget): string {
  const segment = encodeURIComponent;
  switch (target.kind) {
    case 'post':
      return `/posts/${segment(target.id)}/report`;
    case 'comment':
      return `/comments/${segment(target.id)}/report`;
    case 'message':
      return `/conversations/${segment(target.conversationId)}/messages/${segment(target.id)}/report`;
  }
}

/**
 * Whether to offer "Report" on something: not on what you wrote (the server refuses it), nor on a
 * deleted or removed chat message. Posts and comments that are gone aren't shown at all.
 */
export function canReport(
  content: {
    readonly authorId: string;
    readonly deletedAt?: string | null;
    readonly removedByModerator?: boolean;
  },
  me: string,
): boolean {
  return content.authorId !== me && !content.removedByModerator && !content.deletedAt;
}

/**
 * A note as the server keeps it (trimmed, Windows line endings made Unix, blank is none), or why
 * it would be refused, in the server's words.
 */
export function checkReportNote(
  note: string,
): { readonly ok: true; readonly note: string | null } | { readonly ok: false; readonly message: string } {
  const text = note.trim().replace(/\r\n/g, '\n');
  // eslint-disable-next-line no-control-regex -- control characters are what this looks for
  if (/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(text)) {
    return { ok: false, message: 'Remove control characters.' };
  }
  if ([...text].length > MODERATION_LIMITS.noteMaxLength) {
    return { ok: false, message: `Use at most ${MODERATION_LIMITS.noteMaxLength} characters.` };
  }
  // Bidi embeddings, overrides and isolates, which can make a note read differently from what it says.
  if (/[\u202a-\u202e\u2066-\u2069]/.test(text)) {
    return { ok: false, message: 'Remove characters that change the direction of text.' };
  }
  return { ok: true, note: text === '' ? null : text };
}
