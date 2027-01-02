import type {
  CaseOutcome,
  CaseStatus,
  ConversationKind,
  LiveContent,
  LiveState,
  ModerationCase,
  ModerationOverview,
  ModerationPlace,
  ReportedContentKind
} from '@beacon/core';
import {
  infiniteQueryOptions,
  type QueryClient,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient
} from '@tanstack/react-query';
import {api, contractData} from './api';
import {errorMessage} from './errors';
import {problemOf} from './http';
import {commentHref, type PostHref, postHref} from './links';
import {useCurrentUser} from './session';
import {toast, tryAgain} from './toast';

/** Cases the queue asks for at a time (the server's default). */
export const MODERATION_PAGE_SIZE = 20;

/**
 * How long the overview (what the reader moderates, and how many cases are open) counts as fresh.
 * No event says a case opened yet, so the navigation's badge catches up when the window regains
 * focus after this.
 */
export const MODERATION_OVERVIEW_STALE_MS = 30_000;

/**
 * How long a case counts as fresh. Opening a chat message's case is audited each time it's
 * fetched, so the page doesn't fetch it again as soon as it mounts after its route loaded it.
 */
export const MODERATION_CASE_STALE_MS = 30_000;

/** What a moderator decides. */
export type ResolveAction = 'dismiss' | 'remove';

/** The address of a case's page. */
export type ModerationCaseHref = `/moderation/${string}`;

export function caseHref(id: string): ModerationCaseHref {
  return `/moderation/${encodeURIComponent(id)}`;
}

/** The queue's tabs, as its address holds them: Open is the default, so it stays out. */
export interface ModerationSearch {
  tab?: 'resolved';
}

/** The queue's address parameters, keeping only what it offers. Every key is set. */
export function moderationSearchFrom(search: Record<string, unknown>): ModerationSearch {
  return {tab: search.tab === 'resolved' ? 'resolved' : undefined};
}

/** What was reported, as the queue names its kind. */
export const CONTENT_KIND_LABELS: Readonly<Record<ReportedContentKind, string>> = {
  post: 'Post',
  comment: 'Comment',
  message: 'Chat message'
};

/** The same, in running text ("Remove this post?"). */
export const CONTENT_KIND_WORDS: Readonly<Record<ReportedContentKind, string>> = {
  post: 'post',
  comment: 'comment',
  message: 'message'
};

/** What became of a case's item, in words. */
export const LIVE_STATE_LABELS: Readonly<Record<LiveState, string>> = {
  visible: 'Still visible',
  edited: 'Edited since reported',
  deleted: 'Deleted by its author',
  removed: 'Removed by a moderator',
  gone: 'No longer exists'
};

/** A decision, in words. */
export const OUTCOME_LABELS: Readonly<Record<CaseOutcome, string>> = {
  removed: 'Removed',
  dismissed: 'Dismissed'
};

/** A conversation's kind: moderators never learn which conversation, or who else is in it. */
export const CONVERSATION_KIND_LABELS: Readonly<Record<ConversationKind, string>> = {
  direct: 'One-to-one chat',
  group: 'Group chat'
};

/**
 * Where a case's item is, in words: the group's name; a secret group the reader isn't in, unnamed;
 * a deleted group, named when the reader could see it; or the kind of chat.
 */
export function placeLabel(place: ModerationPlace): string {
  switch (place.kind) {
    case 'group':
      return place.group?.name ?? 'A group';
    case 'secret_group':
      return 'A secret group';
    case 'deleted_group':
      return place.group ? `A deleted group (${place.group.name})` : 'A deleted group';
    case 'conversation':
      return place.conversationKind ? CONVERSATION_KIND_LABELS[place.conversationKind] : 'A chat';
  }
}

/**
 * Where to open a case's item as it is now: the post, or the comment in place on its post. Only
 * when the case gives its IDs (the reader could open it anyway); never a chat message.
 */
export function liveContentHref(kind: ReportedContentKind, live: LiveContent): PostHref | null {
  if (!live.postId || kind === 'message') return null;
  if (kind === 'comment' && live.commentId) {
    return live.commentParentId
      ? commentHref(live.postId, live.commentParentId, live.commentId)
      : commentHref(live.postId, live.commentId);
  }
  return postHref(live.postId);
}

/** Whether the overview says the reader moderates anything, so the queue is for them. */
export function moderatesAnything(
  overview: ModerationOverview | undefined
): overview is ModerationOverview {
  return overview !== undefined && overview.scope !== 'none';
}

/**
 * The moderation queue's API (Eltanin), typed from the server's OpenAPI contract (@beacon/api).
 * Decisions carry the CSRF header (see lib/api.ts).
 */
export const moderationApi = {
  overview: (signal?: AbortSignal) =>
    contractData(api.GET('/api/v1/moderation/overview', {signal})),
  cases: (status: CaseStatus, cursor: string | null, signal?: AbortSignal) =>
    contractData(
      api.GET('/api/v1/moderation/cases', {
        params: {query: {status, cursor: cursor ?? undefined, limit: MODERATION_PAGE_SIZE}},
        signal
      })
    ),
  get: (id: string, signal?: AbortSignal) =>
    contractData(api.GET('/api/v1/moderation/cases/{id}', {params: {path: {id}}, signal})),
  resolve: (id: string, action: ResolveAction, note: string | null) => {
    const request = {params: {path: {id}}, body: {note}};
    return contractData(
      action === 'dismiss'
        ? api.POST('/api/v1/moderation/cases/{id}/dismiss', request)
        : api.POST('/api/v1/moderation/cases/{id}/remove', request)
    );
  }
};

/**
 * Query keys. The lists sit under `lists()`, apart from each case's `detail()`, so a decision can
 * refresh every list without fetching the case it just stored (which, for a chat message, would be
 * audited as another look).
 */
export const moderationKeys = {
  all: ['moderation'] as const,
  overview: () => ['moderation', 'overview'] as const,
  lists: () => ['moderation', 'cases'] as const,
  list: (status: CaseStatus) => ['moderation', 'cases', status] as const,
  detail: (id: string) => ['moderation', 'case', id] as const
};

/** What the reader moderates and how many cases are open, checked again on focus once stale. */
export const moderationOverviewQuery = queryOptions({
  queryKey: moderationKeys.overview(),
  queryFn: ({signal}) => moderationApi.overview(signal),
  staleTime: MODERATION_OVERVIEW_STALE_MS,
  refetchOnWindowFocus: true
});

/** Cases of `status`, a page at a time: open ones oldest first, resolved ones newest first. */
export function moderationCasesQuery(status: CaseStatus) {
  return infiniteQueryOptions({
    queryKey: moderationKeys.list(status),
    queryFn: ({pageParam, signal}) => moderationApi.cases(status, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor
  });
}

/**
 * One case in full. Fetching a chat message's case is audited as a look each time, so it's fetched
 * only when the page asks for it (and again when someone else decided it first), never because
 * the window regained focus or the connection came back.
 */
export function moderationCaseQuery(id: string) {
  return queryOptions({
    queryKey: moderationKeys.detail(id),
    queryFn: ({signal}) => moderationApi.get(id, signal),
    staleTime: MODERATION_CASE_STALE_MS,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false
  });
}

/**
 * The overview, for the navigation's Reports section and its badge. Nothing is asked while nobody
 * is signed in: the data stays undefined, which `moderatesAnything` reads as moderating nothing.
 */
export function useModerationOverview() {
  const isSignedIn = useCurrentUser() !== undefined;
  return useQuery({...moderationOverviewQuery, enabled: isSignedIn});
}

export function useModerationCases(status: CaseStatus) {
  return useInfiniteQuery(moderationCasesQuery(status));
}

export function useModerationCase(id: string) {
  return useQuery(moderationCaseQuery(id));
}

/** What the reader is told when another moderator decided a case first. */
export const CASE_RESOLVED_MESSAGE = 'Someone else already resolved this';

/** What a case's page says when the case isn't the reader's to see (or doesn't exist). */
export const CASE_GONE_MESSAGE =
  'It may be about something you wrote, or you may no longer moderate where it was posted.';

/** Lists and the open count change with every decision. */
function refreshQueue(queryClient: QueryClient) {
  void queryClient.invalidateQueries({queryKey: moderationKeys.lists()});
  void queryClient.invalidateQueries({queryKey: moderationKeys.overview()});
}

/**
 * Stores a case a decision returned, and refreshes the lists and the open count. A fetch of the
 * case still on its way is called off first: it started before the decision, so its answer would
 * put the case back as it was.
 */
export async function storeResolvedCase(
  queryClient: QueryClient,
  resolved: ModerationCase
): Promise<void> {
  const key = moderationKeys.detail(resolved.id);
  await queryClient.cancelQueries({queryKey: key});
  queryClient.setQueryData(key, resolved);
  refreshQueue(queryClient);
}

function doneMessage(action: ResolveAction, kind: ReportedContentKind): string {
  return action === 'dismiss' ? 'Report dismissed' : `${CONTENT_KIND_LABELS[kind]} removed`;
}

function failedMessage(action: ResolveAction, kind: ReportedContentKind | undefined): string {
  if (action === 'dismiss') return 'The report wasn’t dismissed.';
  return `The ${kind ? CONTENT_KIND_WORDS[kind] : 'content'} wasn’t removed.`;
}

/**
 * Dismissing a case, or removing what it's about, with an optional note (checked first with
 * `checkReportNote`). The decided case goes into the cache and the queue's lists and count are
 * refreshed; a toast says what happened. When someone else decided it first (`409
 * case_resolved`), the case is fetched again, to show their decision, and the reader is told.
 */
export function useResolveCase(id: string, action: ResolveAction) {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (note: string | null) => moderationApi.resolve(id, action, note),
    onSuccess: async decided => {
      await storeResolvedCase(queryClient, decided);
      toast('positive', doneMessage(action, decided.contentKind));
    },
    onError: (error, note) => {
      if (problemOf(error)?.code === 'case_resolved') {
        void queryClient.invalidateQueries({queryKey: moderationKeys.detail(id)});
        refreshQueue(queryClient);
        toast('info', CASE_RESOLVED_MESSAGE);
        return;
      }
      const kind = queryClient.getQueryData<ModerationCase>(moderationKeys.detail(id))?.contentKind;
      toast(
        'negative',
        `${failedMessage(action, kind)} ${errorMessage(error, {
          not_found: `It’s no longer yours to decide. ${CASE_GONE_MESSAGE}`
        })}`,
        tryAgain(error, () => mutation.mutate(note))
      );
    }
  });
  return mutation;
}
