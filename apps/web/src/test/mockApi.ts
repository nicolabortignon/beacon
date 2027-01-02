import {
  type ApiErrorCode,
  type ApiProblem,
  CLIENT_HEADER,
  type CreateReportRequest,
  type DirectoryFacets,
  type OrgLogo,
  type PersonPhoto,
  type Post,
  type PreferencesUpdate,
  type Report,
  type ReportedContentKind,
  type Theme,
  type User,
  type UserSummary
} from '@beacon/core';
import {vi} from 'vitest';
import {postReactionsFixture} from './engagementFixtures';
import {
  admin,
  colleagues,
  health,
  member,
  ORG_NAME,
  owner,
  postFixture,
  sessionFor,
  summaryOf
} from './fixtures';
import {reportFixture} from './reportFixtures';

/** A request the app made, as seen by the mock server. */
export interface MockRequest {
  method: string;
  /** Path without the query, e.g. `/api/v1/users`. */
  path: string;
  url: URL;
  headers: Headers;
  /** Values of the `:name` segments in the matched route. */
  params: Record<string, string>;
  /** The JSON body, if any. */
  body: unknown;
}

export type MockHandler = (request: MockRequest) => Response | Promise<Response>;

/** Handlers keyed by `METHOD /path`, where the path may contain `:name` segments. */
export type MockRoutes = Record<string, MockHandler>;

export interface MockApiOptions {
  /** The signed-in person, or null when nobody is. Defaults to the organisation's owner. */
  user?: User | null;
  /** Whether the instance still needs first-run setup. */
  needsSetup?: boolean;
  /** The organisation's name once set up. Defaults to Northwind (`ORG_NAME`). */
  orgName?: string;
  /** The organisation's logo once set up (see `orgLogo` in @beacon/core). Defaults to none. */
  orgLogo?: OrgLogo | null;
  /** The theme saved on the signed-in person's account. Defaults to System, as on the server. */
  theme?: Theme;
  /** Extra or replacement handlers. */
  routes?: MockRoutes;
}

export function json(body: unknown, init?: ResponseInit): Response {
  return Response.json(body, init);
}

export function noContent(): Response {
  return new Response(null, {status: 204});
}

/** A problem+json error response with Beacon's `code`. */
export function problem(
  status: number,
  code: ApiErrorCode,
  extra: Partial<ApiProblem> = {},
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify({type: 'about:blank', title: code, status, code, ...extra}), {
    status,
    headers: {'Content-Type': 'application/problem+json', ...headers}
  });
}

const UNSAFE_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** What the mock server remembers between requests. */
interface MockState {
  user: User | null;
  theme: Theme;
}

function defaultRoutes(
  state: MockState,
  {needsSetup = false, orgName = ORG_NAME, orgLogo = null}: MockApiOptions
): MockRoutes {
  return {
    'GET /api/health': () => json(health),
    // Before setup there's no organisation, so neither a name nor a logo.
    'GET /api/v1/setup': () =>
      json(
        needsSetup ? {needsSetup, orgName: null, orgLogo: null} : {needsSetup, orgName, orgLogo}
      ),
    'GET /api/v1/auth/session': () =>
      state.user ? json(sessionFor(state.user)) : problem(401, 'unauthorized'),
    'GET /api/v1/me/preferences': () =>
      state.user ? json({theme: state.theme}) : problem(401, 'unauthorized'),
    'PATCH /api/v1/me/preferences': ({body}) => {
      if (!state.user) return problem(401, 'unauthorized');
      state.theme = (body as PreferencesUpdate).theme ?? state.theme;
      return json({theme: state.theme});
    },
    'POST /api/v1/auth/logout': () => {
      state.user = null;
      return noContent();
    },
    // An organisation where nobody has posted yet.
    'GET /api/v1/feed': () => json({items: [], nextCursor: null, seenPostId: null}),
    'GET /api/v1/groups': () => json({items: [], nextCursor: null}),
    // Nothing announced, and (whoever is signed in) nothing to offer publishing on.
    'GET /api/v1/announcements/pending': () => json({items: [], viewerCanPublish: false}),
    // The moderation queue (Eltanin): whoever is signed in moderates nothing, so the queue is
    // refused and no case is theirs. Tests that moderate replace these, e.g. with
    // `moderationQueue()` from test/moderationQueueFixtures.ts.
    'GET /api/v1/moderation/overview': () =>
      state.user ? json({scope: 'none', openCases: 0}) : problem(401, 'unauthorized'),
    'GET /api/v1/moderation/cases': () => problem(403, 'forbidden'),
    'GET /api/v1/moderation/cases/:id': () => problem(404, 'not_found'),
    'POST /api/v1/moderation/cases/:id/dismiss': () => problem(404, 'not_found'),
    'POST /api/v1/moderation/cases/:id/remove': () => problem(404, 'not_found')
  };
}

// Profile photos (Canopus): fixtures that carry one, and the photo endpoints. -----------------

/** Photo number `n`, as the server names a photo's two squares. */
export function personPhoto(n = 1): PersonPhoto {
  const mediaId = `0192f1e4-7c3a-7d2e-9b10-${String(n).padStart(12, '0')}`;
  return {thumb: `/api/v1/media/${mediaId}/thumb`, large: `/api/v1/media/${mediaId}/large`};
}

/** The photo `PUT /users/me/photo` gives the signed-in person. */
export const NEXT_PHOTO = personPhoto(99);

/** `person` (a User, a UserSummary, a profile…) with photo number `n`. */
export function withPhoto<P extends {photo: PersonPhoto | null}>(person: P, n = 1): P {
  return {...person, photo: personPhoto(n)};
}

/**
 * The photo endpoints, as the server answers them when all goes well: setting the signed-in
 * person's photo gives them `NEXT_PHOTO` (and the session follows), removing it leaves them
 * without, and owners' and admins' removal of anyone's answers 204. Tests replace them for
 * refusals.
 */
function photoRoutes(state: MockState): MockRoutes {
  return {
    'PUT /api/v1/users/me/photo': () => {
      if (!state.user) return problem(401, 'unauthorized');
      state.user = {...state.user, photo: NEXT_PHOTO};
      return json(state.user);
    },
    'DELETE /api/v1/users/me/photo': () => {
      if (!state.user) return problem(401, 'unauthorized');
      state.user = {...state.user, photo: null};
      return json(state.user);
    },
    // After `me`, which this pattern matches too.
    'DELETE /api/v1/users/:id/photo': () => noContent()
  };
}

// Faces (Canopus part 5): posts carrying the last people to react and to see them. ------------

/**
 * The last people to react, newest first: Maya Lindqvist and Theo Mensah with photos 11 and 13,
 * Priya Raman with her initials; all three with initials alone without `photos`.
 */
export function reactorFaces({photos = true}: {photos?: boolean} = {}): UserSummary[] {
  return [owner, admin, member]
    .map(summaryOf)
    .map((person, index) => (photos && index !== 1 ? withPhoto(person, 11 + index) : person));
}

/**
 * The last people to see a post, newest first: three colleagues, the first and last with photos
 * 21 and 23; all three with initials alone without `photos`.
 */
export function viewerFaces({photos = true}: {photos?: boolean} = {}): UserSummary[] {
  return colleagues(3, 300).map((person, index) =>
    photos && index !== 1 ? withPhoto(person, 21 + index) : person
  );
}

/**
 * Post `n` with faces, as its author and the group's admins and moderators are answered it: 14
 * reactions, the last by `reactorFaces()`, and seen by 57, last by `viewerFaces()`. With
 * `viewer: {canSeeSeenBy: false}` it's as everyone else gets it, without `recentlySeenBy`.
 */
export function postWithFaces(
  n: number,
  {photos = true, ...fields}: Parameters<typeof postFixture>[1] & {photos?: boolean} = {}
): Post {
  const canSeeSeenBy = fields.viewer?.canSeeSeenBy ?? true;
  return postFixture(n, {
    reactions: postReactionsFixture(
      {like: 8, celebrate: 3, love: 2, insightful: 1},
      null,
      reactorFaces({photos})
    ),
    seenCount: 57,
    recentlySeenBy: canSeeSeenBy ? viewerFaces({photos}) : [],
    ...fields,
    viewer: {canSeeSeenBy, ...fields.viewer}
  });
}

// ----------------------------------------------------------------------------------------------

function matchPath(pattern: string, path: string): Record<string, string> | undefined {
  const expected = pattern.split('/');
  const actual = path.split('/');
  if (expected.length !== actual.length) return undefined;
  const params: Record<string, string> = {};
  for (const [index, segment] of expected.entries()) {
    const value = actual[index] ?? '';
    if (segment.startsWith(':')) params[segment.slice(1)] = decodeURIComponent(value);
    else if (segment !== value) return undefined;
  }
  return params;
}

async function readBody(request: Request): Promise<unknown> {
  const text = await request.text();
  return text === '' ? undefined : JSON.parse(text);
}

/**
 * Replaces fetch with an in-memory Beacon server for one test. By default setup is complete, the
 * owner is signed in, and unknown routes answer 404. Unsafe requests without
 * `X-Beacon-Client: web` answer 403, as the server does. Every request is recorded.
 */
export function mockApi(options: MockApiOptions = {}) {
  const state: MockState = {
    user: options.user === undefined ? owner : options.user,
    theme: options.theme ?? 'system'
  };
  const routes = new Map(
    Object.entries({
      ...defaultRoutes(state, options),
      ...photoRoutes(state),
      ...facetRoutes(),
      ...options.routes
    })
  );
  const requests: MockRequest[] = [];

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      const recorded: MockRequest = {
        method: request.method,
        path: url.pathname,
        url,
        headers: request.headers,
        params: {},
        body: await readBody(request)
      };
      requests.push(recorded);
      // Like the server's CSRF guard, so a page test fails if anything bypasses lib/api.ts.
      if (UNSAFE_METHODS.has(request.method) && request.headers.get(CLIENT_HEADER) !== 'web') {
        return problem(403, 'forbidden', {detail: `${CLIENT_HEADER}: web is required.`});
      }
      for (const [key, handler] of routes) {
        const [method, pattern = ''] = key.split(' ');
        if (method !== request.method) continue;
        const params = matchPath(pattern, url.pathname);
        if (!params) continue;
        recorded.params = params;
        return handler(recorded);
      }
      return problem(404, 'not_found');
    })
  );

  return {
    requests,
    /** Requests that matched `METHOD /path` (with `:name` segments), in order. */
    calls(key: string): MockRequest[] {
      const [method, pattern = ''] = key.split(' ');
      return requests.filter(r => r.method === method && matchPath(pattern, r.path) !== undefined);
    },
    /** Adds or replaces a handler from now on. */
    on(key: string, handler: MockHandler): void {
      routes.set(key, handler);
    },
    /** Who `GET /auth/session` answers for from now on (null: the session is gone). */
    setUser(user: User | null): void {
      state.user = user;
    }
  };
}

export type MockApi = ReturnType<typeof mockApi>;

// Reporting (Eltanin, part 2). Spread `reportRoutes()` into a test's `routes`: reporting a post, a
// comment or a chat message answers 201 with a new report, and reporting the same one again (while
// the report is open) answers 200 with the report already made, unchanged, as the server does.

/** The three report endpoints, remembering what was reported. */
export function reportRoutes(): MockRoutes {
  const made = new Map<string, Report>();
  const report =
    (contentKind: ReportedContentKind): MockHandler =>
    ({path, body}) => {
      const existing = made.get(path);
      if (existing) return json(existing);
      const {reason, note} = body as CreateReportRequest;
      const created = reportFixture(made.size + 1, {contentKind, reason, note: note ?? null});
      made.set(path, created);
      return json(created, {status: 201});
    };
  return {
    'POST /api/v1/posts/:id/report': report('post'),
    'POST /api/v1/comments/:id/report': report('comment'),
    'POST /api/v1/conversations/:id/messages/:messageId/report': report('message')
  };
}

/** `GET /posts/{id}` of a post a moderator removed, for someone who could read it. */
export function removedByModerator(): Response {
  return problem(410, 'content_removed', {detail: 'A moderator removed this post.'});
}

// Directory filters (Canopus, slice 2). --------------------------------------------------------

/**
 * `GET /users/facets` when nobody has a department or a location. Before the tests' own routes,
 * so a test's `GET /api/v1/users/:id` doesn't answer for it; tests replace it with
 * `directoryFacets(…)`.
 */
function facetRoutes(): MockRoutes {
  return {'GET /api/v1/users/facets': () => json({departments: [], locations: []})};
}

/** `GET /users/facets`' answer, from `[value, count]` pairs, as the server sends them. */
export function directoryFacets(
  departments: [string, number][],
  locations: [string, number][] = []
): DirectoryFacets {
  const facet = ([value, count]: [string, number]) => ({value, count});
  return {departments: departments.map(facet), locations: locations.map(facet)};
}
