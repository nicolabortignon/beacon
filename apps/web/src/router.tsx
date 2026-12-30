import {type QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  type RouterHistory
} from '@tanstack/react-router';
import {AppRoot, AppShell} from './app/AppShell';
import {ComingSoon} from './routes/coming-soon';
import {RouteError} from './routes/error';
import {HomePage} from './routes/home';
import {NotFoundPage} from './routes/not-found';
import {SignInPage} from './routes/sign-in';

interface RouterContext {
  queryClient: QueryClient;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: AppRoot,
  notFoundComponent: NotFoundPage
});

/** Pages inside the app frame (navigation, search, account menu). */
const shellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'shell',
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
  component: () => (
    <ComingSoon
      title="People"
      heading="The people directory is on its way"
      description="You'll be able to find anyone in your organisation here."
    />
  )
});

const adminRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'admin',
  component: () => (
    <ComingSoon
      title="Admin"
      heading="Admin tools are on their way"
      description="People, groups and settings for your organisation will be managed here."
    />
  )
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

/** Outside the app frame. */
const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'sign-in',
  component: SignInPage
});

const routeTree = rootRoute.addChildren([
  shellRoute.addChildren([
    homeRoute,
    groupsRoute,
    chatRoute,
    peopleRoute,
    adminRoute,
    unknownPageRoute
  ]),
  signInRoute
]);

export function createAppRouter({
  queryClient,
  history
}: {
  queryClient: QueryClient;
  history?: RouterHistory;
}) {
  return createRouter({
    routeTree,
    history,
    context: {queryClient},
    // Routes don't inherit a parent's errorComponent, so the default covers the root and every page.
    defaultErrorComponent: RouteError,
    Wrap: ({children}) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
