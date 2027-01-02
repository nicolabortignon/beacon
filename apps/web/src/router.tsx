import {normaliseHashtag, parseSearchType, type SearchType} from '@beacon/core';
import {ProgressCircle} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {type QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  notFound,
  redirect,
  type RouterHistory
} from '@tanstack/react-router';
import {AppRoot, AppShell} from './app/AppShell';
import {announcementQuery} from './lib/announcements';
import {auditFiltersFrom} from './lib/auditLog';
import {deploymentSearchFrom} from './lib/deployment';
import {conversationQuery} from './lib/chat';
import {groupQuery} from './lib/groups';
import {groupsFiltersFrom} from './lib/groupsAdmin';
import {moderationCaseQuery, moderationSearchFrom} from './lib/moderation';
import {directoryFiltersFrom, profileQuery} from './lib/people';
import {peopleFiltersFrom} from './lib/peopleAdmin';
import {
  loadSession,
  loadSessionOrReason,
  safeReturnPath,
  type SignedOutReason,
  setupStatusQuery,
  watchForSignIn,
  watchForSignOut
} from './lib/session';
import {LiveUpdates} from './live';
import {LiveUnreadCounts} from './notifications/LiveUnreadCounts';
import {RouteError} from './routes/error';
import {NotFoundPage} from './routes/not-found';
import {GroupPageSkeleton, PostPageSkeleton, ProfilePageSkeleton} from './ui/PageSkeletons';

/**
 * Each page is its own chunk, loaded when it's first visited, so the first load carries only the
 * app frame. The router waits for a page's chunk before showing it.
 */
const pages = {
  home: lazyRouteComponent(() => import('./routes/home'), 'HomePage'),
  post: lazyRouteComponent(() => import('./routes/post'), 'PostPage'),
  hashtag: lazyRouteComponent(() => import('./routes/hashtag'), 'HashtagPage'),
  search: lazyRouteComponent(() => import('./routes/search'), 'SearchPage'),
  groups: lazyRouteComponent(() => import('./routes/groups'), 'GroupsPage'),
  group: lazyRouteComponent(() => import('./routes/group'), 'GroupPage'),
  chatLayout: lazyRouteComponent(() => import('./chat/ChatLayout'), 'ChatLayout'),
  chat: lazyRouteComponent(() => import('./routes/chat'), 'ChatPage'),
  conversation: lazyRouteComponent(() => import('./routes/chat-conversation'), 'ConversationPage'),
  people: lazyRouteComponent(() => import('./routes/people'), 'PeoplePage'),
  person: lazyRouteComponent(() => import('./routes/person'), 'PersonPage'),
  me: lazyRouteComponent(() => import('./routes/me'), 'MePage'),
  saved: lazyRouteComponent(() => import('./routes/saved'), 'SavedPage'),
  settings: lazyRouteComponent(() => import('./routes/settings'), 'SettingsLayout'),
  profileSettings: lazyRouteComponent(
    () => import('./routes/settings-profile'),
    'ProfileSettingsPage'
  ),
  securitySettings: lazyRouteComponent(
    () => import('./routes/settings-security'),
    'SecuritySettingsPage'
  ),
  optionsSettings: lazyRouteComponent(
    () => import('./routes/settings-options'),
    'OptionsSettingsPage'
  ),
  admin: lazyRouteComponent(() => import('./routes/admin-people'), 'AdminLayout'),
  adminPeople: lazyRouteComponent(() => import('./routes/admin-people'), 'AdminPeoplePage'),
  adminGroups: lazyRouteComponent(() => import('./routes/admin-groups'), 'AdminGroupsPage'),
  adminOrganisation: lazyRouteComponent(
    () => import('./routes/admin-organisation'),
    'AdminOrganisationPage'
  ),
  adminPeopleImport: lazyRouteComponent(
    () => import('./routes/admin-people-import'),
    'AdminPeopleImportPage'
  ),
  adminSampleData: lazyRouteComponent(
    () => import('./routes/admin-sample-data'),
    'AdminSampleDataPage'
  ),
  notifications: lazyRouteComponent(() => import('./routes/notifications'), 'NotificationsPage'),
  announcements: lazyRouteComponent(() => import('./routes/announcements'), 'AnnouncementsPage'),
  announcement: lazyRouteComponent(() => import('./routes/announcement'), 'AnnouncementPage'),
  adminAudit: lazyRouteComponent(() => import('./routes/admin-audit'), 'AdminAuditPage'),
  adminDeployment: lazyRouteComponent(
    () => import('./routes/admin-deployment'),
    'AdminDeploymentPage'
  ),
  reports: lazyRouteComponent(() => import('./routes/admin-people'), 'ReportsLayout'),
  moderation: lazyRouteComponent(() => import('./routes/moderation'), 'ModerationPage'),
  moderationCase: lazyRouteComponent(
    () => import('./routes/moderation-case'),
    'ModerationCasePage'
  ),
  changelog: lazyRouteComponent(() => import('./routes/changelog'), 'ChangelogPage'),
  signIn: lazyRouteComponent(() => import('./routes/sign-in'), 'SignInPage'),
  setup: lazyRouteComponent(() => import('./routes/setup'), 'SetupPage'),
  invite: lazyRouteComponent(() => import('./routes/invite'), 'InvitePage'),
  reset: lazyRouteComponent(() => import('./routes/reset'), 'ResetPasswordPage')
};

/** Loads every page's chunk now, e.g. so tests don't wait for them. */
export async function preloadPages(): Promise<void> {
  await Promise.all(Object.values(pages).map(page => page.preload?.()));
}

/**
 * Shown in place of a page whose chunk (or data) takes more than a second to arrive, when its
 * layout isn't known here (playbook §4.2: a spinner for an unknown wait). Pages whose layout is
 * known show their own skeleton instead (`pendingComponent`).
 */
function PagePending() {
  return (
    <div className={style({display: 'flex', flexGrow: 1, justifyContent: 'center', padding: 32})}>
      <ProgressCircle isIndeterminate aria-label="Loading page" />
    </div>
  );
}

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
 * The app frame, with the tab's connection to the realtime stream (live updates) and the
 * signed-in person's unread counts for its badges.
 */
function SignedInShell() {
  return (
    <LiveUpdates>
      <LiveUnreadCounts>
        <AppShell />
      </LiveUnreadCounts>
    </LiveUpdates>
  );
}

/**
 * Pages inside the app frame (navigation, search, account menu). They need a signed-in person:
 * anyone else goes to the sign-in page, which brings them back here afterwards, and says why
 * when their session ended because their password was changed.
 */
const shellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'shell',
  beforeLoad: async ({context: {queryClient}, location}) => {
    await requireCompletedSetup(queryClient);
    const signedIn = await loadSessionOrReason(queryClient);
    if (!signedIn.session) {
      throw redirect({
        to: '/sign-in',
        search: {redirect: location.href, reason: signedIn.reason},
        replace: true
      });
    }
  },
  component: SignedInShell
});

const homeRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/',
  component: pages.home
});

const postRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'posts/$id',
  // A comment to show in place (a notification links to it): `comment`, and `reply` for a reply
  // in its thread. Every key is set explicitly: the router merges this over the raw parameters.
  validateSearch: (search: Record<string, unknown>): {comment?: string; reply?: string} => {
    const comment = idParam(search.comment);
    return {comment, reply: comment ? idParam(search.reply) : undefined};
  },
  component: pages.post,
  pendingComponent: PostPageSkeleton
});

const hashtagRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'hashtags/$tag',
  // One address (and one cached feed) per hashtag: #Launch and #launch are the same. An address
  // with no hashtag in it has no page.
  beforeLoad: ({params}) => {
    const tag = normaliseHashtag(params.tag);
    if (tag === null) throw notFound();
    if (tag !== params.tag) throw redirect({to: '/hashtags/$tag', params: {tag}, replace: true});
  },
  component: pages.hashtag,
  notFoundComponent: NotFoundPage
});

/** A UUID, as Beacon's IDs are. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A UUID from the address, or undefined for anything else. */
function idParam(value: unknown): string | undefined {
  return typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : undefined;
}

/** Search text from the address, trimmed; empty means none. (Numbers arrive parsed as JSON.) */
function searchText(value: unknown): string | undefined {
  const text = value == null ? '' : String(value).trim();
  return text === '' ? undefined : text;
}

const searchRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'search',
  // Every key is set explicitly: the router merges this over the raw parameters. `all` is the
  // default type, so it stays out of the address.
  validateSearch: (search: Record<string, unknown>): {q?: string; type?: SearchType} => {
    const type = parseSearchType(search.type);
    return {q: searchText(search.q), type: type === 'all' ? undefined : type};
  },
  component: pages.search
});

const groupsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'groups',
  // Every key is set explicitly: the router merges this over the raw parameters.
  validateSearch: (search: Record<string, unknown>): {tab?: 'discover'; q?: string} => ({
    tab: search.tab === 'discover' ? 'discover' : undefined,
    q: searchText(search.q)
  }),
  component: pages.groups
});

const groupRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'groups/$id',
  validateSearch: (search: Record<string, unknown>): {tab?: 'about' | 'members'} => ({
    tab: search.tab === 'about' || search.tab === 'members' ? search.tab : undefined
  }),
  // Loaded before the page shows, so its heading (the focus target) is there on arrival. Errors
  // are left to the page, which explains them.
  loader: ({context: {queryClient}, params: {id}}) => queryClient.prefetchQuery(groupQuery(id)),
  component: pages.group,
  pendingComponent: GroupPageSkeleton
});

/**
 * Chat (Atria): from 1280px the reader's conversations beside its pages, in a split view that
 * fills the window, the list staying put between conversations (see ChatLayout). Below 1280px,
 * just the page.
 */
const chatRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'chat',
  staticData: {fillsWindow: 'wide'},
  component: pages.chatLayout
});

/** The reader's conversations; from 1280px, a pane to choose one beside them. */
const chatIndexRoute = createRoute({
  getParentRoute: () => chatRoute,
  path: '/',
  component: pages.chat
});

/**
 * One conversation: it fills the window at every width (see AppShell), its messages scrolling
 * inside it. An address that isn't a conversation's ID has no page.
 */
const conversationRoute = createRoute({
  getParentRoute: () => chatRoute,
  path: '$id',
  staticData: {fillsWindow: true},
  beforeLoad: ({params}) => {
    if (!UUID.test(params.id)) throw notFound();
  },
  // Loaded before the page shows, so its heading (the focus target) is there on arrival, and the
  // unread line is placed from the reader's marker as it is now. Errors are left to the page.
  loader: ({context: {queryClient}, params: {id}}) =>
    queryClient.prefetchQuery(conversationQuery(id)),
  component: pages.conversation,
  notFoundComponent: NotFoundPage
});

const notificationsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'notifications',
  component: pages.notifications
});

/** One announcement: who has acknowledged it and who hasn't, and ending or un-publishing it. */
const announcementRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'announcements/$id',
  // Loaded before the page shows, so its heading (the focus target) is there on arrival. Errors
  // are left to the page, which explains them.
  loader: ({context: {queryClient}, params: {id}}) =>
    queryClient.prefetchQuery(announcementQuery(id)),
  component: pages.announcement
});

// The Me tab on narrow screens: your profile, People, settings, Admin and signing out.
const meRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'me',
  component: pages.me
});

// The reader's saved posts (Alpheratz), from the account menu, the Me page and their own profile.
const savedRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'saved',
  component: pages.saved
});

const peopleRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'people',
  // The router merges what this returns over the raw parameters, so every key is set explicitly.
  // (A search for "123" arrives as a number, since parameters are parsed as JSON.) `focus` is the
  // person the org chart opens at: a UUID, or nothing. The directory's filters (Canopus) drop
  // what the server would refuse, so a hand-edited address lists everyone rather than failing.
  validateSearch: (
    search: Record<string, unknown>
  ): {
    q?: string;
    tab?: 'org-chart';
    focus?: string;
    department?: string;
    location?: string;
  } => ({
    q: searchText(search.q),
    tab: search.tab === 'org-chart' ? 'org-chart' : undefined,
    focus: typeof search.focus === 'string' && UUID.test(search.focus) ? search.focus : undefined,
    ...directoryFiltersFrom(search)
  }),
  component: pages.people
});

const personRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'people/$id',
  // Loaded before the page shows, so its heading (the focus target) is there on arrival. Errors
  // are left to the page, which explains them.
  loader: ({context: {queryClient}, params: {id}}) => queryClient.prefetchQuery(profileQuery(id)),
  component: pages.person,
  pendingComponent: ProfilePending
});

/** The profile's skeleton, told whose profile it is: the reader's own has other buttons. */
function ProfilePending() {
  const {id} = personRoute.useParams();
  return <ProfilePageSkeleton personId={id} />;
}

const settingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'settings',
  component: pages.settings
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
  component: pages.profileSettings
});

const securitySettingsRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: 'security',
  component: pages.securitySettings
});

const optionsSettingsRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: 'options',
  component: pages.optionsSettings
});

/** Organisation admin, for owners and admins only. */
const adminRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'admin',
  component: pages.admin
});

const adminIndexRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({to: '/admin/people', replace: true});
  }
});

/** Everyone in the organisation, filtered by what its address says (see peopleFiltersFrom). */
const adminPeopleRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'people',
  validateSearch: peopleFiltersFrom,
  component: pages.adminPeople
});

/** Importing people from a CSV file: choose, preview, import, download the links. */
const adminPeopleImportRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'people/import',
  component: pages.adminPeopleImport
});

/** Every group, filtered by what its address says (see groupsFiltersFrom). */
const adminGroupsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'groups',
  validateSearch: groupsFiltersFrom,
  component: pages.adminGroups
});

/** Company announcements, live and ended, each linking to its report. */
const adminAnnouncementsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'announcements',
  component: pages.announcements
});

/** The organisation's name and logo. */
const adminOrganisationRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'organisation',
  component: pages.adminOrganisation
});

const adminSampleDataRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'sample-data',
  component: pages.adminSampleData
});

/** The audit log, filtered by what its address says (see auditFiltersFrom). */
const adminAuditRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'audit',
  validateSearch: auditFiltersFrom,
  component: pages.adminAudit
});

/** The Current deployment page (Nunki), its range in the address (see deploymentSearchFrom). */
const adminDeploymentRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'deployment',
  validateSearch: deploymentSearchFrom,
  component: pages.adminDeployment
});

/** Admin's Reports tab is the moderation queue, which group moderators use too. */
const adminReportsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'reports',
  beforeLoad: () => {
    throw redirect({to: '/moderation', replace: true});
  }
});

/**
 * The Reports pages (Eltanin), at their own addresses: inside Admin's tabs for owners and admins,
 * on their own for group admins and moderators.
 */
const reportsRoute = createRoute({
  getParentRoute: () => shellRoute,
  id: 'reports',
  component: pages.reports
});

/** The moderation queue (Eltanin): open or resolved cases, by what its address says. */
const moderationRoute = createRoute({
  getParentRoute: () => reportsRoute,
  path: 'moderation',
  validateSearch: moderationSearchFrom,
  component: pages.moderation
});

/** One case. Loaded before the page shows, so its heading is there on arrival. */
const moderationCaseRoute = createRoute({
  getParentRoute: () => reportsRoute,
  path: 'moderation/$caseId',
  loader: ({context: {queryClient}, params: {caseId}}) =>
    queryClient.prefetchQuery(moderationCaseQuery(caseId)),
  component: pages.moderationCase
});

/** What's new: every release in CHANGELOG.md, with the running version marked. */
const changelogRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'changelog',
  component: pages.changelog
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

/**
 * Outside the app frame. Someone already signed in goes straight on. `reason` says why the last
 * session ended, when the page explains it (their password was changed).
 */
const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'sign-in',
  // Set explicitly even when refused: the router merges this over the raw parameters.
  validateSearch: (
    search: Record<string, unknown>
  ): {redirect?: string; reason?: SignedOutReason} => ({
    redirect: safeReturnPath(search.redirect),
    reason: search.reason === 'password_changed' ? 'password_changed' : undefined
  }),
  beforeLoad: async ({context: {queryClient}, search}) => {
    await requireCompletedSetup(queryClient);
    if (await loadSession(queryClient)) {
      throw redirect({href: search.redirect ?? '/', replace: true});
    }
  },
  component: pages.signIn
});

/** First-run setup, only while the instance has no organisation yet. */
const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'setup',
  beforeLoad: async ({context: {queryClient}}) => {
    const {needsSetup} = await queryClient.ensureQueryData(setupStatusQuery);
    if (!needsSetup) throw redirect({to: '/sign-in', replace: true});
  },
  component: pages.setup
});

/** Invites are public; someone already signed in is asked to sign out before accepting. */
const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'invite/$token',
  loader: ({context: {queryClient}}) => loadSession(queryClient).catch(() => null),
  component: pages.invite
});

/**
 * Password reset links (Hadar) are public, like invites; someone already signed in is asked to
 * sign out first.
 */
const resetRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'reset/$token',
  loader: ({context: {queryClient}}) => loadSession(queryClient).catch(() => null),
  component: pages.reset
});

const routeTree = rootRoute.addChildren([
  shellRoute.addChildren([
    homeRoute,
    postRoute,
    hashtagRoute,
    searchRoute,
    groupsRoute,
    groupRoute,
    chatRoute.addChildren([chatIndexRoute, conversationRoute]),
    notificationsRoute,
    announcementRoute,
    meRoute,
    savedRoute,
    peopleRoute,
    personRoute,
    settingsRoute.addChildren([
      settingsIndexRoute,
      profileSettingsRoute,
      securitySettingsRoute,
      optionsSettingsRoute
    ]),
    adminRoute.addChildren([
      adminIndexRoute,
      adminPeopleRoute,
      adminPeopleImportRoute,
      adminGroupsRoute,
      adminAnnouncementsRoute,
      adminOrganisationRoute,
      adminAuditRoute,
      adminDeploymentRoute,
      adminReportsRoute,
      adminSampleDataRoute
    ]),
    reportsRoute.addChildren([moderationRoute, moderationCaseRoute]),
    changelogRoute,
    unknownPageRoute
  ]),
  signInRoute,
  setupRoute,
  inviteRoute,
  resetRoute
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
    defaultPendingComponent: PagePending,
    Wrap: ({children}) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  });
  // A session that expires or is revoked while the app is open: back to sign-in, then back here,
  // with any posts that weren't published. Pages outside the app frame (sign-in, setup, invites,
  // reset links) handle their own 401s.
  watchForSignIn(queryClient);
  watchForSignOut(queryClient, reason => {
    if (!router.state.matches.some(match => match.routeId === shellRoute.id)) return;
    void router.navigate({
      to: '/sign-in',
      search: {redirect: router.state.location.href, reason},
      replace: true,
      // Nothing waiting on the page can stop this, or go without the session anyway.
      ignoreBlocker: true
    });
  });
  return router;
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
