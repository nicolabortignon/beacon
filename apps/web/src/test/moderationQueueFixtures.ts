import type {
  CaseReport,
  CaseStatus,
  ContentSnapshot,
  ModerationCase,
  ModerationCaseSummary,
  ModerationCasesPage,
  ResolveCaseRequest,
  User
} from '@beacon/core';
import {admin, member, owner, summaryOf} from './fixtures';
import {json, type MockRoutes, problem} from './mockApi';

// Reports at Northwind, for the moderation queue (Eltanin).

export const ENGINES_GROUP = {
  id: '0190a5d2-0000-7000-b000-000000000030',
  name: 'Engines',
  privacy: 'open'
} as const;

export const REPORTED_POST_ID = '0190a5d2-0000-7000-b000-000000000031';
export const REPORTED_COMMENT_ID = '0190a5d2-0000-7000-b000-000000000032';
export const PARENT_COMMENT_ID = '0190a5d2-0000-7000-b000-000000000033';

/** A case's ID: `n` tells cases apart. */
export function caseId(n: number): string {
  return `0190a5d2-0000-7000-d000-${String(n).padStart(12, '0')}`;
}

/** A case as the queue lists it: an open case about a post in Engines, by Theo, reported once. */
export function caseSummary(
  n: number,
  fields: Partial<ModerationCaseSummary> = {}
): ModerationCaseSummary {
  return {
    id: caseId(n),
    contentKind: 'post',
    status: 'open',
    place: {kind: 'group', group: ENGINES_GROUP, conversationKind: null},
    author: summaryOf(member),
    excerpt: `Reported post ${n}`,
    reportCount: 1,
    reasons: [{reason: 'spam', count: 1}],
    openedAt: '2027-01-05T09:00:00Z',
    lastReportedAt: '2027-01-05T09:00:00Z',
    resolution: null,
    ...fields
  };
}

/** A chat message's case, as the queue lists it: no author, no excerpt. */
export function messageCaseSummary(
  n: number,
  fields: Partial<ModerationCaseSummary> = {}
): ModerationCaseSummary {
  return caseSummary(n, {
    contentKind: 'message',
    place: {kind: 'conversation', group: null, conversationKind: 'direct'},
    author: null,
    excerpt: null,
    ...fields
  });
}

/** What was reported, as it was. */
export function snapshot(n: number, fields: Partial<ContentSnapshot> = {}): ContentSnapshot {
  return {
    id: `0190a5d2-0000-7000-e000-${String(n).padStart(12, '0')}`,
    takenAt: '2027-01-05T09:00:00Z',
    body: `Reported post ${n}`,
    attachments: [],
    pollOptions: null,
    createdAt: '2027-01-04T16:00:00Z',
    editedAt: null,
    ...fields
  };
}

/** One person's report in a case. */
export function caseReport(
  n: number,
  reporter: User,
  fields: Partial<CaseReport> = {}
): CaseReport {
  return {
    id: `0190a5d2-0000-7000-f000-${String(n).padStart(12, '0')}`,
    reporter: summaryOf(reporter),
    reason: 'spam',
    note: null,
    createdAt: '2027-01-05T09:00:00Z',
    snapshotId: snapshot(1).id,
    ...fields
  };
}

/** A case in full: by default case 1, open, about Theo's post, reported by Priya as spam. */
export function moderationCase(
  n: number,
  fields: Partial<ModerationCase> = {}
): ModerationCase {
  const {author, ...summary} = caseSummary(n);
  return {
    ...summary,
    author: author ?? summaryOf(member),
    snapshots: [snapshot(1, {body: `Reported post ${n}`})],
    reports: [caseReport(1, admin)],
    live: {
      state: 'visible',
      editedAt: null,
      postId: REPORTED_POST_ID,
      commentId: null,
      commentParentId: null
    },
    ...fields
  };
}

/** `c`, resolved by the owner with `outcome` and `note`. */
export function resolved(
  c: ModerationCase,
  outcome: 'removed' | 'dismissed',
  note: string | null = null
): ModerationCase {
  return {
    ...c,
    status: 'resolved',
    resolution: {
      outcome,
      resolvedAt: '2027-01-05T10:00:00Z',
      resolvedBy: summaryOf(owner),
      note
    },
    live: outcome === 'removed' ? {...c.live, state: 'removed'} : c.live
  };
}

/**
 * A moderator's queue, as the server keeps it: open and resolved cases in pages of `pageSize`
 * (cursors are the index of the next case), each case in full, and dismissing or removing one
 * resolving it (a second decision is `409 case_resolved`). The overview counts what's open.
 */
export function moderationQueue({
  cases,
  scope = 'organisation',
  pageSize = 20
}: {
  cases: ModerationCase[];
  scope?: 'organisation' | 'groups';
  pageSize?: number;
}): MockRoutes {
  const byId = new Map(cases.map(c => [c.id, c]));
  const listed = (status: CaseStatus) => [...byId.values()].filter(c => c.status === status);
  const summary = ({snapshots, reports, live, ...rest}: ModerationCase): ModerationCaseSummary => ({
    ...rest,
    author: rest.contentKind === 'message' ? null : rest.author,
    excerpt: rest.contentKind === 'message' ? null : rest.excerpt
  });
  const decide =
    (outcome: 'removed' | 'dismissed'): MockRoutes[string] =>
    ({params, body}) => {
      const c = byId.get(params.id ?? '');
      if (!c) return problem(404, 'not_found');
      if (c.status === 'resolved') return problem(409, 'case_resolved');
      const decided = resolved(c, outcome, (body as ResolveCaseRequest | undefined)?.note ?? null);
      byId.set(c.id, decided);
      return json(decided);
    };
  return {
    'GET /api/v1/moderation/overview': () =>
      json({scope, openCases: Math.min(listed('open').length, 100)}),
    'GET /api/v1/moderation/cases': ({url}) => {
      const status = (url.searchParams.get('status') ?? 'open') as CaseStatus;
      const start = Number(url.searchParams.get('cursor') ?? 0);
      const all = listed(status);
      const items = all.slice(start, start + pageSize).map(summary);
      const next = start + pageSize < all.length ? String(start + pageSize) : null;
      return json({items, nextCursor: next} satisfies ModerationCasesPage);
    },
    'GET /api/v1/moderation/cases/:id': ({params}) => {
      const c = byId.get(params.id ?? '');
      return c ? json(c) : problem(404, 'not_found');
    },
    'POST /api/v1/moderation/cases/:id/dismiss': decide('dismissed'),
    'POST /api/v1/moderation/cases/:id/remove': decide('removed')
  };
}
