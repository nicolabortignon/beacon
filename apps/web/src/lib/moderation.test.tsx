import type {ModerationCase} from '@beacon/core';
import {Provider, ToastContainer} from '@react-spectrum/s2';
import {
  focusManager,
  onlineManager,
  type QueryClient,
  QueryClientProvider
} from '@tanstack/react-query';
import {act, renderHook, screen, waitFor} from '@testing-library/react';
import type {ReactNode} from 'react';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {owner, sessionFor} from '../test/fixtures';
import {json, type MockApi, mockApi, problem} from '../test/mockApi';
import {
  caseId,
  caseSummary,
  ENGINES_GROUP,
  moderationCase,
  PARENT_COMMENT_ID,
  REPORTED_COMMENT_ID,
  REPORTED_POST_ID,
  resolved
} from '../test/moderationQueueFixtures';
import {
  caseHref,
  liveContentHref,
  moderatesAnything,
  moderationKeys,
  moderationSearchFrom,
  placeLabel,
  useModerationCase,
  useModerationCases,
  useModerationOverview,
  useResolveCase
} from './moderation';
import {createQueryClient} from './queryClient';
import {sessionQueryKey} from './session';

const OVERVIEW = 'GET /api/v1/moderation/overview';
const CASES = 'GET /api/v1/moderation/cases';
const CASE = 'GET /api/v1/moderation/cases/:id';
const DISMISS = 'POST /api/v1/moderation/cases/:id/dismiss';
const REMOVE = 'POST /api/v1/moderation/cases/:id/remove';

let queryClient: QueryClient;

beforeEach(() => {
  queryClient = createQueryClient({maxRetries: 0});
});

function wrapper({children}: {children: ReactNode}) {
  return (
    <QueryClientProvider client={queryClient}>
      <Provider locale="en-GB">
        {children}
        <ToastContainer placement="bottom" />
      </Provider>
    </QueryClientProvider>
  );
}

const signIn = () => queryClient.setQueryData(sessionQueryKey, sessionFor(owner));

describe('moderationSearchFrom', () => {
  it('keeps the Resolved tab and drops anything else', () => {
    expect(moderationSearchFrom({tab: 'resolved'})).toEqual({tab: 'resolved'});
    expect(moderationSearchFrom({tab: 'open'})).toEqual({tab: undefined});
    expect(moderationSearchFrom({tab: 3, x: 'y'})).toEqual({tab: undefined});
  });
});

describe('placeLabel', () => {
  it('names the group (a deleted one when it can), or says a secret group or which kind of chat', () => {
    expect(placeLabel({kind: 'group', group: ENGINES_GROUP, conversationKind: null})).toBe(
      'Engines'
    );
    expect(placeLabel({kind: 'secret_group', group: null, conversationKind: null})).toBe(
      'A secret group'
    );
    expect(placeLabel({kind: 'deleted_group', group: null, conversationKind: null})).toBe(
      'A deleted group'
    );
    expect(placeLabel({kind: 'deleted_group', group: ENGINES_GROUP, conversationKind: null})).toBe(
      'A deleted group (Engines)'
    );
    expect(placeLabel({kind: 'conversation', group: null, conversationKind: 'direct'})).toBe(
      'One-to-one chat'
    );
    expect(placeLabel({kind: 'conversation', group: null, conversationKind: 'group'})).toBe(
      'Group chat'
    );
  });
});

describe('caseHref and liveContentHref', () => {
  it('address a case, and the live post or comment only when the case gives its IDs', () => {
    expect(caseHref('a/b')).toBe('/moderation/a%2Fb');
    const live = {
      state: 'visible',
      editedAt: null,
      postId: REPORTED_POST_ID,
      commentId: null,
      commentParentId: null
    } as const;
    expect(liveContentHref('post', live)).toBe(`/posts/${REPORTED_POST_ID}`);
    expect(liveContentHref('comment', {...live, commentId: REPORTED_COMMENT_ID})).toBe(
      `/posts/${REPORTED_POST_ID}?comment=${REPORTED_COMMENT_ID}`
    );
    expect(
      liveContentHref('comment', {
        ...live,
        commentId: REPORTED_COMMENT_ID,
        commentParentId: PARENT_COMMENT_ID
      })
    ).toBe(`/posts/${REPORTED_POST_ID}?comment=${PARENT_COMMENT_ID}&reply=${REPORTED_COMMENT_ID}`);
    expect(liveContentHref('post', {...live, postId: null})).toBeNull();
    expect(liveContentHref('message', live)).toBeNull();
  });
});

describe('useModerationOverview', () => {
  it('asks whoever is signed in what they moderate, and keeps the answer for 30 seconds', async () => {
    const api = mockApi({routes: {[OVERVIEW]: () => json({scope: 'groups', openCases: 4})}});
    signIn();

    const {result} = renderHook(() => useModerationOverview(), {wrapper});

    await waitFor(() => expect(result.current.data).toEqual({scope: 'groups', openCases: 4}));
    expect(api.calls(OVERVIEW)).toHaveLength(1);
    expect(moderatesAnything(result.current.data)).toBe(true);
    expect(queryClient.getQueryCache().find({queryKey: moderationKeys.overview()})?.isStale()).toBe(
      false
    );
  });

  it('asks nothing when nobody is signed in, and moderates nothing then', async () => {
    const api = mockApi({user: null});

    const {result} = renderHook(() => useModerationOverview(), {wrapper});

    await act(async () => {});
    expect(api.calls(OVERVIEW)).toHaveLength(0);
    expect(result.current.data).toBeUndefined();
    expect(moderatesAnything(result.current.data)).toBe(false);
    expect(moderatesAnything({scope: 'none', openCases: 0})).toBe(false);
  });
});

describe('useModerationCases', () => {
  it('lists cases of a status a page at a time, following the cursor', async () => {
    const api = mockApi({
      routes: {
        [CASES]: ({url}) =>
          url.searchParams.get('cursor')
            ? json({items: [caseSummary(2)], nextCursor: null})
            : json({items: [caseSummary(1)], nextCursor: 'next'})
      }
    });

    const {result} = renderHook(() => useModerationCases('resolved'), {wrapper});

    await waitFor(() => expect(result.current.data?.pages).toHaveLength(1));
    expect(result.current.hasNextPage).toBe(true);
    await act(() => result.current.fetchNextPage());
    await waitFor(() =>
      expect(result.current.data?.pages.flatMap(page => page.items).map(c => c.id)).toEqual([
        caseId(1),
        caseId(2)
      ])
    );
    const queries = api.calls(CASES).map(call => Object.fromEntries(call.url.searchParams));
    expect(queries).toEqual([
      {status: 'resolved', limit: '20'},
      {status: 'resolved', limit: '20', cursor: 'next'}
    ]);
  });
});

describe('useModerationCase', () => {
  afterEach(() => {
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
  });

  it('never fetches a case again on focus or on reconnecting, as the overview does', async () => {
    // Fetching a chat message's case is audited as a look: switching tabs mustn't make one.
    const open = moderationCase(1, {contentKind: 'message'});
    const api = mockApi({
      routes: {
        [CASE]: () => json(open),
        [OVERVIEW]: () => json({scope: 'organisation', openCases: 1})
      }
    });
    signIn();
    const {result} = renderHook(
      () => ({case: useModerationCase(open.id), overview: useModerationOverview()}),
      {wrapper}
    );
    await waitFor(() => expect(result.current.case.data).toBeDefined());
    await waitFor(() => expect(result.current.overview.data).toBeDefined());
    // Both stale, as if the reader had been away for a while.
    const longAgo = Date.now() - 10 * 60_000;
    act(() => {
      queryClient.setQueryData(moderationKeys.detail(open.id), open, {updatedAt: longAgo});
      queryClient.setQueryData(
        moderationKeys.overview(),
        {scope: 'organisation', openCases: 1},
        {updatedAt: longAgo}
      );
    });

    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(api.calls(OVERVIEW)).toHaveLength(2));
    act(() => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await act(async () => {});

    expect(api.calls(CASE)).toHaveLength(1);
  });
});

describe('useResolveCase', () => {
  const open = moderationCase(1);
  let api: MockApi;

  beforeEach(() => {
    api = mockApi({
      routes: {
        [CASE]: () => json(open),
        [DISMISS]: ({body}) =>
          json(resolved(open, 'dismissed', (body as {note: string | null}).note)),
        [REMOVE]: () => json(resolved(open, 'removed')),
        [OVERVIEW]: () => json({scope: 'organisation', openCases: 0}),
        [CASES]: () => json({items: [], nextCursor: null})
      }
    });
    signIn();
  });

  function renderCaseAnd(action: 'dismiss' | 'remove') {
    return renderHook(
      () => ({case: useModerationCase(open.id), resolve: useResolveCase(open.id, action)}),
      {wrapper}
    );
  }

  it('sends the note, keeps the decided case, refreshes the lists and the count, and says so', async () => {
    const {result} = renderCaseAnd('dismiss');
    await waitFor(() => expect(result.current.case.data?.status).toBe('open'));
    queryClient.setQueryData(moderationKeys.list('open'), {pages: [], pageParams: []});
    queryClient.setQueryData(moderationKeys.overview(), {scope: 'organisation', openCases: 1});

    await act(() => result.current.resolve.mutateAsync('Not spam: a launch note.'));

    expect(api.calls(DISMISS).map(call => [call.params.id, call.body])).toEqual([
      [open.id, {note: 'Not spam: a launch note.'}]
    ]);
    expect(queryClient.getQueryData<ModerationCase>(moderationKeys.detail(open.id))).toMatchObject(
      {status: 'resolved', resolution: {outcome: 'dismissed', note: 'Not spam: a launch note.'}}
    );
    expect(queryClient.getQueryState(moderationKeys.list('open'))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(moderationKeys.overview())?.isInvalidated).toBe(true);
    // The case it returned is kept: nothing fetches it again.
    expect(api.calls(CASE)).toHaveLength(1);
    expect(await screen.findByText('Report dismissed')).toBeDefined();
  });

  it('keeps the decided case over a fetch of it that started before the decision', async () => {
    let answer: () => void = () => {};
    const late = new Promise<void>(resolve => {
      answer = resolve;
    });
    const {result} = renderCaseAnd('dismiss');
    await waitFor(() => expect(result.current.case.data?.status).toBe('open'));
    // Fetching the case again (its page asked for it) before the decision, answered after it.
    api.on(CASE, async () => {
      await late;
      return json(open);
    });
    act(() => {
      void queryClient.refetchQueries({queryKey: moderationKeys.detail(open.id)});
    });
    await waitFor(() => expect(api.calls(CASE)).toHaveLength(2));

    await act(() => result.current.resolve.mutateAsync(null));
    await act(async () => {
      answer();
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(queryClient.getQueryData<ModerationCase>(moderationKeys.detail(open.id))?.status).toBe(
      'resolved'
    );
    expect(result.current.case.data?.status).toBe('resolved');
  });

  it('names what was removed', async () => {
    const {result} = renderCaseAnd('remove');
    await waitFor(() => expect(result.current.case.data).toBeDefined());

    await act(() => result.current.resolve.mutateAsync(null));

    expect(api.calls(REMOVE)[0]?.body).toEqual({note: null});
    expect(await screen.findByText('Post removed')).toBeDefined();
  });

  it('fetches the case again when someone else decided it first, and says so', async () => {
    const decided = resolved(open, 'removed');
    api.on(DISMISS, () => problem(409, 'case_resolved'));
    const {result} = renderCaseAnd('dismiss');
    await waitFor(() => expect(result.current.case.data?.status).toBe('open'));
    api.on(CASE, () => json(decided));

    await act(async () => {
      await result.current.resolve.mutateAsync(null).catch(() => {});
    });

    await waitFor(() => expect(result.current.case.data?.status).toBe('resolved'));
    expect(api.calls(CASE)).toHaveLength(2);
    expect(await screen.findByText('Someone else already resolved this')).toBeDefined();
  });

  it('says what went wrong otherwise, offering to try again when that could help', async () => {
    api.on(REMOVE, () => problem(503, 'busy'));
    const {result} = renderCaseAnd('remove');
    await waitFor(() => expect(result.current.case.data).toBeDefined());

    await act(async () => {
      await result.current.resolve.mutateAsync('A note').catch(() => {});
    });

    expect(
      await screen.findByText(
        'The post wasn’t removed. Beacon ran into a problem. Try again in a moment.'
      )
    ).toBeDefined();
    api.on(REMOVE, () => json(resolved(open, 'removed')));
    act(() => screen.getByRole('button', {name: 'Try again'}).click());
    await waitFor(() => expect(api.calls(REMOVE)).toHaveLength(2));
    expect(api.calls(REMOVE)[1]?.body).toEqual({note: 'A note'});
  });
});
