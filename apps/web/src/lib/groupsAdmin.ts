import type {
  AdminGroup,
  AdminGroupsFilters,
  AdminGroupsPage,
  ApiErrorCode,
  GroupPrivacy,
  GroupState,
  SetGroupRequirementRequest
} from '@beacon/core';
import {infiniteQueryOptions, queryOptions} from '@tanstack/react-query';
import {api, contractData} from './api';
import {errorMessage} from './errors';
import {formatDateTime} from './format';
import {problemOf} from './http';

/** Groups the admin console asks for at a time. */
export const GROUPS_ADMIN_PAGE_SIZE = 50;

/** The longest search the server takes. */
const MAX_QUERY = 100;

export const STATE_LABELS: Record<GroupState, string> = {
  active: 'Active',
  archived: 'Archived',
  deleted: 'Deleted'
};

/** Every privacy, most open first, as the server lists a group's options. */
export const PRIVACIES: readonly GroupPrivacy[] = ['open', 'closed', 'secret'];
const STATES = Object.keys(STATE_LABELS) as GroupState[];

/**
 * The filters in the address, keeping only what the page offers: a search the server takes, a
 * privacy, a state, and whether to show only groups without an admin, or only required groups.
 * Every key is set, since the router merges this over the raw parameters.
 */
export function groupsFiltersFrom(search: Record<string, unknown>): AdminGroupsFilters {
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  const q = text(search.q);
  const privacy = text(search.privacy);
  const state = text(search.state);
  return {
    q: q && q.length <= MAX_QUERY ? q : undefined,
    privacy: PRIVACIES.find(known => known === privacy),
    state: STATES.find(known => known === state),
    // The router reads `?needsAdmin=true` as the boolean.
    needsAdmin: search.needsAdmin === true || search.needsAdmin === 'true' ? true : undefined,
    required: search.required === true || search.required === 'true' ? true : undefined
  };
}

/** What the console calls a group: its name, or, for a secret group the reader isn't in, that. */
export function groupLabel(group: Pick<AdminGroup, 'name'>): string {
  return group.name ?? 'Secret group you’re not in';
}

/**
 * When a hidden group was created, to the minute ("3 Jan 2027, 09:00"): what tells such groups
 * apart, with no name to go by, in their row and their actions menu.
 */
export function hiddenCreated(group: Pick<AdminGroup, 'createdAt'>): string {
  return formatDateTime(group.createdAt);
}

/** Something the reader may do to a group, from the actions menu. */
export type GroupAction =
  | 'appoint-admin'
  | 'change-privacy'
  | 'require'
  | 'edit-requirement'
  | 'stop-requiring'
  | 'archive'
  | 'unarchive'
  | 'delete'
  | 'restore';

/**
 * What the reader may do to `group`, as the server says (`viewer`), in the menu's order: deleting
 * last. A deleted group can only be restored.
 */
export function groupActions(group: AdminGroup): GroupAction[] {
  if (group.deletedAt) return group.viewer.canRestore ? ['restore'] : [];
  const actions: GroupAction[] = [];
  if (group.viewer.canAppointAdmin) actions.push('appoint-admin');
  if (group.viewer.privacyOptions.length > 0) actions.push('change-privacy');
  if (group.viewer.canRequire) actions.push(group.isRequired ? 'edit-requirement' : 'require');
  if (group.isRequired && group.viewer.canStopRequiring) actions.push('stop-requiring');
  if (group.viewer.canArchive) actions.push(group.archivedAt ? 'unarchive' : 'archive');
  if (group.viewer.canDelete) actions.push('delete');
  return actions;
}

/**
 * The badge a required group gets in the list: "Required" for everyone (and for a hidden group,
 * whose list is its own), "Required for 12 people" for a list; `null` when it isn't required.
 */
export function requirementLabel(group: Pick<AdminGroup, 'isRequired' | 'requirement'>): string | null {
  if (!group.isRequired) return null;
  const count = group.requirement?.peopleCount;
  if (group.requirement?.scope !== 'people' || count === null || count === undefined) {
    return 'Required';
  }
  return `Required for ${count === 1 ? '1 person' : `${count.toLocaleString('en-GB')} people`}`;
}

/**
 * Why a change was refused, in words: the server's own reason when it gave one (a refusal about a
 * particular group, or a member who can't be appointed), otherwise the page's wording for the
 * code, otherwise the usual message.
 */
export function refusal(
  error: unknown,
  messages: Partial<Record<ApiErrorCode, string>> = {}
): string {
  const problem = problemOf(error);
  if (problem?.code && messages[problem.code]) return errorMessage(error, messages);
  if (problem?.code === 'forbidden' && problem.problem?.detail) return problem.problem.detail;
  const field = problem?.fieldErrors.userId ?? problem?.fieldErrors.confirmName;
  if (field) return field;
  return errorMessage(error, messages);
}

/** The admin console's API for groups (Fomalhaut), for owners and admins. */
export const groupsAdminApi = {
  page: (
    filters: AdminGroupsFilters,
    cursor: string | null,
    signal?: AbortSignal
  ): Promise<AdminGroupsPage> =>
    contractData(
      api.GET('/api/v1/admin/groups', {
        params: {
          query: {
            ...filters,
            cursor: cursor ?? undefined,
            limit: GROUPS_ADMIN_PAGE_SIZE
          }
        },
        signal
      })
    ),
  /** Appoints `userId`, or, left out, the member there longest (groups without an admin). */
  appointAdmin: (id: string, userId?: string) =>
    contractData(
      api.POST('/api/v1/admin/groups/{id}/admins', {
        params: {path: {id}},
        body: userId ? {userId} : {}
      })
    ),
  changePrivacy: (id: string, privacy: GroupPrivacy) =>
    contractData(
      api.PUT('/api/v1/admin/groups/{id}/privacy', {
        params: {path: {id}},
        body: {privacy}
      })
    ),
  /** Deletes the group (soft: restorable), `confirmName` being its name as the reader typed it. */
  deleteGroup: (id: string, confirmName: string) =>
    contractData(
      api.POST('/api/v1/admin/groups/{id}/delete', {
        params: {path: {id}},
        body: {confirmName}
      })
    ),
  restoreGroup: (id: string) =>
    contractData(api.POST('/api/v1/admin/groups/{id}/restore', {params: {path: {id}}})),
  /** Who the group is required for, with its list's people (Gacrux). */
  requirement: (id: string, signal?: AbortSignal) =>
    contractData(
      api.GET('/api/v1/admin/groups/{id}/requirement', {params: {path: {id}}, signal})
    ),
  /** How many people a requirement would cover and add; changes nothing. */
  previewRequirement: (id: string, body: SetGroupRequirementRequest, signal?: AbortSignal) =>
    contractData(
      api.POST('/api/v1/admin/groups/{id}/requirement/preview', {
        params: {path: {id}},
        body,
        signal
      })
    ),
  setRequirement: (id: string, body: SetGroupRequirementRequest) =>
    contractData(
      api.PUT('/api/v1/admin/groups/{id}/requirement', {params: {path: {id}}, body})
    ),
  stopRequiring: (id: string) =>
    contractData(api.DELETE('/api/v1/admin/groups/{id}/requirement', {params: {path: {id}}}))
};

/** Every page of the console's groups, whatever the filters. */
export const ADMIN_GROUPS_KEY = ['admin', 'groups'] as const;

/** Who group `id` is required for, with its list's people: what editing the requirement starts from. */
export function requirementQuery(id: string) {
  return queryOptions({
    queryKey: [...ADMIN_GROUPS_KEY, 'requirement', id],
    queryFn: ({signal}) => groupsAdminApi.requirement(id, signal)
  });
}

/** What setting `request` as group `id`'s requirement would do. */
export function requirementPreviewQuery(id: string, request: SetGroupRequirementRequest) {
  return queryOptions({
    queryKey: [...ADMIN_GROUPS_KEY, 'requirement-preview', id, request],
    queryFn: ({signal}) => groupsAdminApi.previewRequirement(id, request, signal)
  });
}

/** The console's groups for `filters`, by name, a page at a time. */
export function adminGroupsQuery(filters: AdminGroupsFilters) {
  return infiniteQueryOptions({
    queryKey: [...ADMIN_GROUPS_KEY, filters],
    queryFn: ({pageParam, signal}) => groupsAdminApi.page(filters, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor
  });
}
