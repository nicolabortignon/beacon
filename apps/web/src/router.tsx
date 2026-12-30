import {type QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  redirect,
  type RouterHistory
} from '@tanstack/react-router';
import {AppRoot, AppShell} from './app/AppShell';
import {loadSession, safeReturnPath, setupStatusQuery, watchForSignOut} from './lib/session';
import {AdminLayout, AdminPeoplePage} from './routes/admin-people';
import {ComingSoon} from './routes/coming-soon';
import {RouteError} from './routes/error';
import {HomePage} from './routes/home';
import {InvitePage} from './routes/invite';
import {NotFoundPage} from './routes/not-found';
import {PeoplePage} from './routes/people';
import {PersonPage, profileQuery} from './routes/person';
import {SettingsLayout} from './routes/settings';
import {ProfileSettingsPage} from './routes/settings-profile';
import {SecuritySettingsPage} from './routes/settings-security';
import {SetupPage} from './routes/setup';
import {SignInPage} from './routes/sign-in';

interface RouterContext {
  queryClient: QueryClient;
}

/** Sends every page to the setup wizard until the organisation has been created. */
async function requireCompletedSetup(queryClient: QueryClient) {
  const {needsSetup} = await queryClient.ensureQueryData(setupStatusQuery);
  if (needsSetup) throw redirect({to: '/setup', replace: true});
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: AppRoot,
  notFoundComponent: NotFoundPage
});

/**
 * Pages inside the app frame (navigation, search, account menu). They need a signed-in person:
 * anyone else goes to the sign-in page, which brings them back here afterwards.
 */
const shellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'shell',
  beforeLoad: async ({context: {queryClient}, location}) => {
    await requireCompletedSetup(queryClient);
    if (!(await loadSession(queryClient))) {
      throw redirect({to: '/sign-in', search: {redirect: location.href}, replace: true});
    }
  },
  component: AppShell
});

const homeRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/',
  component: HomePage
});

const groupsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'groups',
  component: () => (
    <ComingSoon
      title="Groups"
      heading="Groups are on their way"
      description="Teams, projects and communities will each have a space here."
    />
  )
});

const chatRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'chat',
  component: () => (
    <ComingSoon
      title="Chat"
      heading="Chat is on its way"
      description="Your conversations with colleagues and groups will appear here."
    />
  )
});

const peopleRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'people',
  // The router merges what this returns over the raw parameters, so every key is set explicitly.
  // (A search for "123" arrives as a number, since parameters are parsed as JSON.)
  validateSearch: (search: Record<string, unknown>): {q?: string} => {
    const q = search.q == null ? '' : String(search.q).trim();
    return {q: q === '' ? undefined : q};
  },
  component: PeoplePage
});

const personRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'people/$id',
  // Loaded before the page shows, so its heading (the focus target) is there on arrival. Errors
  // are left to the page, which explains them.
  loader: ({context: {queryClient}, params: {id}}) => queryClient.prefetchQuery(profileQuery(id)),
  component: PersonPage
});

const settingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'settings',
  component: SettingsLayout
});

const settingsIndexRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({to: '/settings/profile', replace: true});
  }
});

const profileSettingsRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: 'profile',
  component: ProfileSettingsPage
});

const securitySettingsRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: 'security',
  component: SecuritySettingsPage
});

/** Organisation admin, for owners and admins only. */
const adminRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'admin',
  component: AdminLayout
});

const adminIndexRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({to: '/admin/people', replace: true});
  }
});

const adminPeopleRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'people',
  component: AdminPeoplePage
});

/**
 * Any other address, shown inside the app frame so the navigation stays available. (The router's
 * not-found handling would fall back to the root route here, because the frame is a pathless
 * layout.)
 */
const unknownPageRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '$',
  component: NotFoundPage
});

/** Outside the app frame. Someone already signed in goes straight on. */
const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'sign-in',
  // Set explicitly even when refused: the router merges this over the raw parameters.
  validateSearch: (search: Record<string, unknown>): {redirect?: string} => ({
    redirect: safeReturnPath(search.redirect)
  }),
  beforeLoad: async ({context: {queryClient}, search}) => {
    await requireCompletedSetup(queryClient);
    if (await loadSession(queryClient)) {
      throw redirect({href: search.redirect ?? '/', replace: true});
    }
  },
  component: SignInPage
});

/** First-run setup, only while the instance has no organisation yet. */
const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'setup',
  beforeLoad: async ({context: {queryClient}}) => {
    const {needsSetup} = await queryClient.ensureQueryData(setupStatusQuery);
    if (!needsSetup) throw redirect({to: '/sign-in', replace: true});
  },
  component: SetupPage
});

/** Invites are public; someone already signed in is asked to sign out before accepting. */
const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'invite/$token',
  loader: ({context: {queryClient}}) => loadSession(queryClient).catch(() => null),
  component: InvitePage
});

const routeTree = rootRoute.addChildren([
  shellRoute.addChildren([
    homeRoute,
    groupsRoute,
    chatRoute,
    peopleRoute,
    personRoute,
    settingsRoute.addChildren([settingsIndexRoute, profileSettingsRoute, securitySettingsRoute]),
    adminRoute.addChildren([adminIndexRoute, adminPeopleRoute]),
    unknownPageRoute
  ]),
  signInRoute,
  setupRoute,
  inviteRoute
]);

export function createAppRouter({
  queryClient,
  history
}: {
  queryClient: QueryClient;
  history?: RouterHistory;
}) {
  const router = createRouter({
    routeTree,
    history,
    context: {queryClient},
    // Routes don't inherit a parent's errorComponent, so the default covers the root and every
    // page.
    defaultErrorComponent: RouteError,
    Wrap: ({children}) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  });
  // A session that expires or is revoked while the app is open: back to sign-in, then back here.
  // Pages outside the app frame (sign-in, setup, invites) handle their own 401s.
  watchForSignOut(queryClient, () => {
    if (!router.state.matches.some(match => match.routeId === shellRoute.id)) return;
    void router.navigate({
      to: '/sign-in',
      search: {redirect: router.state.location.href},
      replace: true
    });
  });
  return router;
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
