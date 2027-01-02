import type {AuditAction, AuditEntry, AuditPage} from '@beacon/core';
import {getLocalTimeZone, parseDate} from '@internationalized/date';
import {infiniteQueryOptions} from '@tanstack/react-query';
import {api, contractData} from './api';

/** Entries the audit log asks for at a time. */
export const AUDIT_PAGE_SIZE = 50;

/** What someone did, as the log says it: a label for every action the server audits. */
export const ACTION_LABELS: Record<AuditAction, string> = {
  'setup.completed': 'Set up the organisation',
  'invite.created': 'Invited someone',
  'invite.revoked': 'Revoked an invite',
  'invite.accepted': 'Accepted an invite',
  'session.revoked': 'Signed out a device',
  'user.updated': 'Updated a profile',
  'user.role_changed': 'Changed someone’s role',
  'user.deactivated': 'Deactivated someone',
  'user.reactivated': 'Reactivated someone',
  'user.photo_removed': 'Removed someone’s photo',
  'user.password_changed': 'Changed their password',
  'user.password_reset_link_created': 'Created a password reset link',
  'user.password_reset_link_revoked': 'Revoked a password reset link',
  'user.password_reset': 'Reset their password with a link',
  'group.created': 'Created a group',
  'group.updated': 'Changed a group’s settings',
  'group.archived': 'Archived a group',
  'group.unarchived': 'Unarchived a group',
  'group.member_added': 'Added someone to a group',
  'group.joined_as_org_admin': 'Joined a group as an organisation admin',
  'group.member_removed': 'Removed someone from a group',
  'group.role_changed': 'Changed someone’s group role',
  'group.request_approved': 'Approved a request to join',
  'group.request_declined': 'Declined a request to join',
  'group.admin_appointed': 'Appointed a group admin',
  'group.deleted': 'Deleted a group',
  'group.restored': 'Restored a group',
  'group.required_set': 'Made a group required',
  'group.required_changed': 'Changed who a group is required for',
  'group.required_cleared': 'Stopped requiring a group',
  'post.removed': 'Removed a post',
  'post.pinned': 'Pinned a post',
  'post.unpinned': 'Unpinned a post',
  'comment.removed': 'Removed a comment',
  'poll.closed': 'Closed a poll',
  'sample_data.added': 'Added sample data',
  'sample_data.removed': 'Removed sample data',
  'announcement.published': 'Published an announcement',
  'announcement.ended': 'Ended an announcement',
  'announcement.unpublished': 'Unpublished an announcement',
  'moderation.removed': 'Removed reported content',
  'moderation.dismissed': 'Dismissed a report',
  'moderation.message_viewed': 'Viewed a reported chat message',
  'people.imported': 'Imported people',
  'instance.updated': 'Updated the organisation'
};

/**
 * An action's label. A newer server may log actions this app doesn't know yet: they show as they
 * are, rather than not at all.
 */
export function actionLabel(action: string): string {
  return Object.hasOwn(ACTION_LABELS, action) ? ACTION_LABELS[action as AuditAction] : action;
}

/**
 * What an entry says someone did: its action's label, except for someone Beacon added to a
 * required group when they became active (`group.member_added` with `via: "requirement"`).
 */
export function entryLabel(entry: Pick<AuditEntry, 'action' | 'details'>): string {
  if (entry.action === 'group.member_added' && entry.details.via === 'requirement') {
    return 'Added to a required group';
  }
  return actionLabel(entry.action);
}

/**
 * What kind of group an owner or admin joined with their admin rights (`group.joined_as_org_admin`
 * records its `privacy`, Peacock): "Secret group" or "Closed group". `null` for every other entry,
 * and for joins recorded before the privacy was.
 */
export function entryPrivacy(entry: Pick<AuditEntry, 'action' | 'details'>): string | null {
  if (entry.action !== 'group.joined_as_org_admin') return null;
  const {privacy} = entry.details;
  if (privacy === 'secret') return 'Secret group';
  if (privacy === 'closed') return 'Closed group';
  return null;
}

/**
 * Kinds of action to filter by, each the server's `action` filter as is: prefixes, which stand for
 * every action they start. Together they cover every action.
 */
export const ACTION_KINDS = [
  {id: 'group.', label: 'Groups'},
  {id: 'post.,poll.', label: 'Posts and polls'},
  {id: 'comment.', label: 'Comments'},
  {id: 'announcement.', label: 'Announcements'},
  {id: 'invite.', label: 'Invites'},
  {id: 'user.,session.,people.', label: 'People and devices'},
  {id: 'moderation.', label: 'Moderation'},
  {id: 'setup.,sample_data.,instance.', label: 'The organisation'}
] as const;

/** Whether `value` is one of the action filters on offer: a kind, or a single action. */
export function isActionFilter(value: string): boolean {
  return ACTION_KINDS.some(kind => kind.id === value) || Object.hasOwn(ACTION_LABELS, value);
}

/** `actor` for what Beacon did by itself, with nobody acting. */
export const SYSTEM_ACTOR = 'system';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether `value` can be the `actor` filter: a person's ID, or the system. */
export function isActorFilter(value: string): boolean {
  return value === SYSTEM_ACTOR || UUID.test(value);
}

/** The audit log's filters, as the page's address holds them. Dates are `YYYY-MM-DD`. */
export interface AuditFilters {
  action?: string;
  actor?: string;
  from?: string;
  to?: string;
}

/** A calendar date, if `value` is one (`2027-01-05`). */
function calendarDate(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  try {
    return parseDate(value);
  } catch {
    return null;
  }
}

/**
 * The filters in the address, keeping only what the page offers: a known action filter, an actor
 * that can be one, and a whole date range, first day first. Every key is set, since the router
 * merges this over the raw parameters.
 */
export function auditFiltersFrom(search: Record<string, unknown>): AuditFilters {
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  const action = text(search.action);
  const actor = text(search.actor);
  const from = calendarDate(search.from);
  const to = calendarDate(search.to);
  const range = from && to && from.compare(to) <= 0;
  return {
    action: isActionFilter(action) ? action : undefined,
    actor: isActorFilter(actor) ? actor.toLowerCase() : undefined,
    from: range ? from.toString() : undefined,
    to: range ? to.toString() : undefined
  };
}

/**
 * The server's query for `filters`: dates become moments in the reader's time zone, from the start
 * of the first day to the end of the last.
 */
export function auditQueryParams(filters: AuditFilters, timeZone = getLocalTimeZone()) {
  const from = calendarDate(filters.from);
  const to = calendarDate(filters.to);
  return {
    action: filters.action,
    actor: filters.actor,
    from: from && to ? from.toDate(timeZone).toISOString() : undefined,
    to: from && to ? to.add({days: 1}).toDate(timeZone).toISOString() : undefined
  };
}

/** The audit log API, for owners and admins. */
export const auditLogApi = {
  page: (
    filters: AuditFilters,
    cursor: string | null,
    signal?: AbortSignal
  ): Promise<AuditPage> =>
    contractData(
      api.GET('/api/v1/admin/audit', {
        params: {
          query: {...auditQueryParams(filters), cursor: cursor ?? undefined, limit: AUDIT_PAGE_SIZE}
        },
        signal
      })
    )
};

/** The audit log for `filters`, newest first, a page at a time. */
export function auditLogQuery(filters: AuditFilters) {
  return infiniteQueryOptions({
    queryKey: ['admin', 'audit', filters],
    queryFn: ({pageParam, signal}) => auditLogApi.page(filters, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor
  });
}

/** An entry's details as text: pretty-printed JSON, never markup. */
export function detailsText(entry: Pick<AuditEntry, 'details'>): string {
  return JSON.stringify(entry.details, null, 2);
}
