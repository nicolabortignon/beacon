import {beforeEach, describe, expect, it, vi} from 'vitest';
import {design, groupRefOf, member, owner, sessionFor, summaryOf} from '../test/fixtures';
import {ApiProblemError} from './http';
import {createQueryClient} from './queryClient';
import {
  clearAccountData,
  isAdminRole,
  loadSession,
  loadSessionOrReason,
  safeReturnPath,
  sessionQueryKey,
  watchForSignIn,
  watchForSignOut
} from './session';
import {type UnsentPost, unsentPostsKey} from './unsent';

const unauthorized = () => new ApiProblemError(401, {type: '', title: '', status: 401});
const passwordChanged = () =>
  new ApiProblemError(401, {type: '', title: '', status: 401, code: 'password_changed'});

describe('watchForSignOut', () => {
  it('clears the account data and signs out once when a query is refused while signed in', async () => {
    const queryClient = createQueryClient({maxRetries: 0});
    queryClient.setQueryData(sessionQueryKey, sessionFor(owner));
    queryClient.setQueryData(['users', 'directory', ''], {pages: []});
    queryClient.setQueryData(['health'], {status: 'ok'});
    const onSignedOut = vi.fn();
    watchForSignOut(queryClient, onSignedOut);

    const refused = () => Promise.reject(unauthorized());
    await Promise.allSettled([
      queryClient.fetchQuery({queryKey: ['me', 'sessions'], queryFn: refused}),
      queryClient.fetchQuery({queryKey: ['invites'], queryFn: refused})
    ]);

    expect(onSignedOut).toHaveBeenCalledOnce();
    expect(queryClient.getQueryData(sessionQueryKey)).toBeUndefined();
    expect(queryClient.getQueryData(['users', 'directory', ''])).toBeUndefined();
    expect(queryClient.getQueryData(['health'])).toEqual({status: 'ok'});
  });

  it('also reacts to refused mutations', async () => {
    const queryClient = createQueryClient({maxRetries: 0});
    queryClient.setQueryData(sessionQueryKey, sessionFor(owner));
    const onSignedOut = vi.fn();
    watchForSignOut(queryClient, onSignedOut);

    await queryClient
      .getMutationCache()
      .build(queryClient, {mutationFn: () => Promise.reject(unauthorized())})
      .execute(undefined)
      .catch(() => {});

    expect(onSignedOut).toHaveBeenCalledOnce();
  });

  it('says why the session ended when the password was changed elsewhere', async () => {
    const queryClient = createQueryClient({maxRetries: 0});
    queryClient.setQueryData(sessionQueryKey, sessionFor(owner));
    const onSignedOut = vi.fn();
    watchForSignOut(queryClient, onSignedOut);

    await queryClient
      .fetchQuery({queryKey: ['invites'], queryFn: () => Promise.reject(passwordChanged())})
      .catch(() => {});

    expect(onSignedOut).toHaveBeenCalledExactlyOnceWith('password_changed');
  });

  it('gives no reason for any other 401', async () => {
    const queryClient = createQueryClient({maxRetries: 0});
    queryClient.setQueryData(sessionQueryKey, sessionFor(owner));
    const onSignedOut = vi.fn();
    watchForSignOut(queryClient, onSignedOut);

    await queryClient
      .getMutationCache()
      .build(queryClient, {mutationFn: () => Promise.reject(unauthorized())})
      .execute(undefined)
      .catch(() => {});

    expect(onSignedOut).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('leaves 401s alone while nobody is signed in, such as a wrong password', async () => {
    const queryClient = createQueryClient({maxRetries: 0});
    const onSignedOut = vi.fn();
    watchForSignOut(queryClient, onSignedOut);

    await queryClient
      .fetchQuery({queryKey: ['session'], queryFn: () => Promise.reject(unauthorized())})
      .catch(() => {});

    expect(onSignedOut).not.toHaveBeenCalled();
  });

  it('ignores other errors', async () => {
    const queryClient = createQueryClient({maxRetries: 0});
    queryClient.setQueryData(sessionQueryKey, sessionFor(owner));
    const onSignedOut = vi.fn();
    watchForSignOut(queryClient, onSignedOut);

    await queryClient
      .fetchQuery({queryKey: ['invites'], queryFn: () => Promise.reject(new ApiProblemError(403))})
      .catch(() => {});

    expect(onSignedOut).not.toHaveBeenCalled();
    expect(queryClient.getQueryData(sessionQueryKey)).toBeDefined();
  });
});

describe('unsent posts when a session ends', () => {
  const unsent = (id: string, patch: Partial<UnsentPost>): UnsentPost => ({
    id: `unsent:${id.repeat(32)}`,
    group: groupRefOf(design),
    author: summaryOf(owner),
    body: `Post ${id}`,
    createdAt: '2026-12-31T09:00:00.000Z',
    idempotencyKey: id.repeat(32),
    status: 'failed',
    error: 'Beacon couldn’t be reached.',
    maybePosted: true,
    ...patch
  });
  const failed = unsent('a', {});
  const sending = unsent('b', {status: 'sending', error: null, maybePosted: false});

  beforeEach(() => {
    sessionStorage.clear();
  });

  /** Signed in as `owner`, with two posts not yet published, and the session watched. */
  function signedInWithUnsentPosts() {
    const queryClient = createQueryClient({maxRetries: 0});
    queryClient.setQueryData(sessionQueryKey, sessionFor(owner));
    queryClient.setQueryData(unsentPostsKey, [sending, failed]);
    watchForSignOut(queryClient, () => {});
    watchForSignIn(queryClient);
    return queryClient;
  }

  async function expireSession(queryClient: ReturnType<typeof createQueryClient>) {
    await queryClient
      .fetchQuery({queryKey: ['feed'], queryFn: () => Promise.reject(unauthorized())})
      .catch(() => {});
  }

  it('keeps them in this tab, for the same person signing in again', async () => {
    const queryClient = signedInWithUnsentPosts();

    await expireSession(queryClient);
    expect(queryClient.getQueryData(unsentPostsKey)).toBeUndefined();

    queryClient.setQueryData(sessionQueryKey, sessionFor(owner));
    expect(queryClient.getQueryData(unsentPostsKey)).toEqual([
      {
        ...sending,
        status: 'failed',
        error: 'Your session ended before it was posted.',
        maybePosted: true
      },
      failed
    ]);
    // Only once.
    expect(sessionStorage.length).toBe(0);
  });

  it('drops them when someone else signs in', async () => {
    const queryClient = signedInWithUnsentPosts();

    await expireSession(queryClient);
    queryClient.setQueryData(sessionQueryKey, sessionFor(member));

    expect(queryClient.getQueryData(unsentPostsKey) ?? []).toEqual([]);
    expect(sessionStorage.length).toBe(0);
  });

  it('keeps nothing when the reader signs out, even after their session ended', async () => {
    const queryClient = signedInWithUnsentPosts();

    await queryClient
      .getMutationCache()
      .build(queryClient, {
        mutationFn: () => Promise.reject(unauthorized()),
        meta: {signsOut: true}
      })
      .execute(undefined)
      .catch(() => {});
    queryClient.setQueryData(sessionQueryKey, sessionFor(owner));

    expect(queryClient.getQueryData(unsentPostsKey) ?? []).toEqual([]);
    expect(sessionStorage.length).toBe(0);
  });

  it('ignores anything in session storage that isn’t posts kept by Beacon', () => {
    const queryClient = createQueryClient({maxRetries: 0});
    watchForSignIn(queryClient);
    sessionStorage.setItem(
      'beacon.unsentPosts',
      JSON.stringify({userId: owner.id, posts: [{id: 'unsent:x', body: 42}]})
    );

    queryClient.setQueryData(sessionQueryKey, sessionFor(owner));

    expect(queryClient.getQueryData(unsentPostsKey) ?? []).toEqual([]);
    expect(sessionStorage.length).toBe(0);
  });
});

describe('loadSession', () => {
  it('is null when the server says nobody is signed in, and passes other failures on', async () => {
    vi.stubGlobal('fetch', async () => Response.json({code: 'unauthorized'}, {status: 401}));
    await expect(loadSession(createQueryClient({maxRetries: 0}))).resolves.toBeNull();

    vi.stubGlobal('fetch', async () => new Response('Bad gateway', {status: 502}));
    await expect(loadSession(createQueryClient({maxRetries: 0}))).rejects.toMatchObject({
      status: 502
    });
  });

  it('uses the cached session without asking the server again', async () => {
    const queryClient = createQueryClient({maxRetries: 0});
    queryClient.setQueryData(sessionQueryKey, sessionFor(owner));

    await expect(loadSession(queryClient)).resolves.toEqual(sessionFor(owner));
  });
});

describe('loadSessionOrReason', () => {
  it('has the session, or none and why when the server said', async () => {
    vi.stubGlobal('fetch', async () => Response.json(sessionFor(owner)));
    await expect(loadSessionOrReason(createQueryClient({maxRetries: 0}))).resolves.toEqual({
      session: sessionFor(owner)
    });

    vi.stubGlobal('fetch', async () =>
      Response.json({code: 'password_changed'}, {status: 401})
    );
    await expect(loadSessionOrReason(createQueryClient({maxRetries: 0}))).resolves.toEqual({
      session: null,
      reason: 'password_changed'
    });

    vi.stubGlobal('fetch', async () => Response.json({code: 'unauthorized'}, {status: 401}));
    await expect(loadSessionOrReason(createQueryClient({maxRetries: 0}))).resolves.toEqual({
      session: null,
      reason: undefined
    });

    vi.stubGlobal('fetch', async () => new Response('Bad gateway', {status: 502}));
    await expect(loadSessionOrReason(createQueryClient({maxRetries: 0}))).rejects.toMatchObject({
      status: 502
    });
  });
});

describe('clearAccountData', () => {
  it('keeps only what belongs to the server, not the person', () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(['setup'], {needsSetup: false, orgName: 'Northwind'});
    queryClient.setQueryData(sessionQueryKey, sessionFor(owner));
    queryClient.setQueryData(['invites'], {items: []});
    queryClient.setQueryData(['invite', 'token'], {orgName: 'Northwind', email: 'a@example.com'});
    queryClient.setQueryData(['reset', 'token'], {orgName: 'Northwind', email: 'a@example.com'});

    clearAccountData(queryClient);

    expect(queryClient.getQueryData(['setup'])).toBeDefined();
    // Invite previews are public, and the invite page still shows one while signing in.
    expect(queryClient.getQueryData(['invite', 'token'])).toBeDefined();
    // So are password reset links' previews, shown while the new password is set.
    expect(queryClient.getQueryData(['reset', 'token'])).toBeDefined();
    expect(queryClient.getQueryData(sessionQueryKey)).toBeUndefined();
    expect(queryClient.getQueryData(['invites'])).toBeUndefined();
  });
});

describe('safeReturnPath', () => {
  it('keeps paths within the app, with their query and fragment', () => {
    expect(safeReturnPath('/people?q=maya#top')).toBe('/people?q=maya#top');
    expect(safeReturnPath('/')).toBe('/');
  });

  it('refuses other sites, odd values and the sign-in page itself', () => {
    for (const value of [
      '//evil.example/',
      // These normalise to a protocol-relative "//evil.example/x".
      '/.//evil.example/x',
      '/..//evil.example/x',
      '/%2e//evil.example/x',
      '/\\evil.example',
      'https://evil.example/',
      'javascript:alert(1)',
      'people',
      '/sign-in',
      '/sign-in?redirect=%2F',
      42,
      undefined
    ]) {
      expect(safeReturnPath(value), String(value)).toBeUndefined();
    }
  });
});

describe('isAdminRole', () => {
  it('is true for owners and admins only', () => {
    expect(isAdminRole('owner')).toBe(true);
    expect(isAdminRole('admin')).toBe(true);
    expect(isAdminRole('member')).toBe(false);
    expect(isAdminRole(undefined)).toBe(false);
  });
});
