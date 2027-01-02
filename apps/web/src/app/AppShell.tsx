import {normaliseSearchQuery} from '@beacon/core';
import {
  Header,
  Heading,
  Menu,
  MenuItem,
  MenuSection,
  MenuTrigger,
  Provider,
  SearchField,
  SideNav,
  SideNavItem,
  SideNavItemContent,
  SideNavItemLink,
  Text,
  ToastContainer
} from '@react-spectrum/s2';
import BellIcon from '@react-spectrum/s2/icons/Bell';
import ChatIcon from '@react-spectrum/s2/icons/Chat';
import HomeIcon from '@react-spectrum/s2/icons/Home';
import PeopleIcon from '@react-spectrum/s2/icons/People';
import ReportAbuseIcon from '@react-spectrum/s2/icons/ReportAbuse';
import SettingsIcon from '@react-spectrum/s2/icons/Settings';
import UserIcon from '@react-spectrum/s2/icons/User';
import UserGroupIcon from '@react-spectrum/s2/icons/UserGroup';
import {css, focusRing, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {
  type NavigateOptions,
  Outlet,
  type ToOptions,
  useLocation,
  useMatches,
  useNavigate,
  useRouter
} from '@tanstack/react-router';
import {useEffect, useState} from 'react';
import {Button as AriaButton, RouterProvider} from 'react-aria-components';
import {signOutWhenReady} from '../lib/beforeSignOut';
import {
  type ChatHref,
  type ExternalHref,
  type GroupHref,
  type HashtagHref,
  type MediaHref,
  type PersonHref,
  type PostHref,
  personHref
} from '../lib/links';
import {
  type ModerationCaseHref,
  moderatesAnything,
  useModerationOverview
} from '../lib/moderation';
import {isAdminRole, useCurrentUser} from '../lib/session';
import {useColorSchemePreference, useThemeFromAccount} from '../lib/themePreference';
import {useSignOut} from '../lib/useSignOut';
import {hitArea} from '../ui/hitArea' with {type: 'macro'};
import {NotificationsLink} from '../ui/NotificationsLink';
import {PersonAvatar} from '../ui/PersonAvatar';
import {TabBar, type TabBarItem} from '../ui/TabBar';
import {
  LabelWithUnread,
  openReports,
  type UnreadCounts,
  UnreadBadge,
  useUnreadCounts
} from '../ui/unread';
import {useMediaQuery} from '../ui/useMediaQuery';
import {SIDE_COLUMN, WIDE_FRAME} from './frame';
import {OrgBrand} from './OrgBrand';
import {PAGE_HEADING_ID} from './PageHeading';
import {VersionFooter} from './VersionFooter';

// S2 and React Aria links take app paths as `href`: route paths (type-checked against the route
// tree), the addresses of people, groups, posts and hashtags, mailto: links, (in posts) links to
// other sites, or attachments to download. App paths navigate through the router's RouterProvider
// in AppRoot; anything on another origin, opening in a new tab or downloading is left to the
// browser.
declare module 'react-aria-components' {
  interface RouterConfig {
    href:
      | ToOptions['to']
      | PersonHref
      | GroupHref
      | PostHref
      // An announcement's acknowledgement report (Ankaa).
      | `/announcements/${string}`
      // People with search parameters, such as the org chart: `?tab=org-chart&focus=…` (Markab).
      | `/people?${string}`
      | HashtagHref
      // A chat conversation (Atria).
      | ChatHref
      // A moderation case (Eltanin).
      | ModerationCaseHref
      | ExternalHref
      | MediaHref
      | `mailto:${string}`;
    routerOptions: Omit<NavigateOptions, keyof ToOptions | 'href'>;
  }
}

declare module '@tanstack/react-router' {
  interface StaticDataRouteOption {
    /**
     * The page fills the window below the header (and above the tab bar), and scrolls inside
     * itself: a chat conversation. `'wide'` fills it only from `SIDE_COLUMN` (1280px), where the
     * chat list sits beside the conversation, and lets the page grow with its content below that.
     * Every other page grows with its content.
     */
    fillsWindow?: boolean | 'wide';
  }
}

const SECTIONS = [
  {id: '/', href: '/', label: 'Home', Icon: HomeIcon},
  {id: '/groups', href: '/groups', label: 'Groups', Icon: UserGroupIcon},
  {id: '/chat', href: '/chat', label: 'Chat', Icon: ChatIcon},
  {id: '/people', href: '/people', label: 'People', Icon: PeopleIcon},
  // The moderation queue (Eltanin), for group admins and moderators. Owners and admins, who
  // moderate everything, find it under Admin, as one of its tabs.
  {
    id: '/moderation',
    href: '/moderation',
    label: 'Reports',
    Icon: ReportAbuseIcon,
    isForModerators: true
  },
  {id: '/admin', href: '/admin/people', label: 'Admin', Icon: SettingsIcon, isAdminOnly: true}
] as const;

/** The top-level section a path belongs to, e.g. "/groups/42" → "/groups". */
function sectionOf(pathname: string): string {
  return `/${pathname.split('/')[1] ?? ''}`;
}

/**
 * The tab bar on narrow screens, as in the mobile app. People, Reports, Settings and Admin open
 * from the Me page, which stands in for the side navigation's extra sections and the account menu.
 */
const TABS: readonly TabBarItem[] = [
  {id: '/', href: '/', label: 'Home', icon: <HomeIcon />},
  {id: '/groups', href: '/groups', label: 'Groups', icon: <UserGroupIcon />},
  {id: '/chat', href: '/chat', label: 'Chat', icon: <ChatIcon />},
  {id: '/notifications', href: '/notifications', label: 'Notifications', icon: <BellIcon />},
  {id: '/me', href: '/me', label: 'Me', icon: <UserIcon />}
];

const SECTIONS_UNDER_ME = new Set(['/me', '/settings', '/admin', '/moderation']);

/** The unread count each section's tab and side navigation item shows, by section. */
const UNREAD_IN: Readonly<Record<string, keyof UnreadCounts>> = {
  '/chat': 'chat',
  '/notifications': 'notifications'
};

function unreadIn(section: string, counts: UnreadCounts): number {
  const key = UNREAD_IN[section];
  return key ? counts[key] : 0;
}

/**
 * The tab a page belongs to, or null for pages outside every tab (a post, a hashtag, someone
 * else's profile). The Me tab covers what opens from the Me page: People, your own profile, your
 * settings, Reports and Admin.
 */
function tabOf(pathname: string, ownId: string | undefined): string | null {
  const section = sectionOf(pathname);
  if (section === '/people') {
    const isList = pathname.replace(/\/$/, '') === '/people';
    const isOwnProfile = ownId !== undefined && pathname === personHref(ownId);
    return isList || isOwnProfile ? '/me' : null;
  }
  if (SECTIONS_UNDER_ME.has(section)) return '/me';
  return TABS.some(tab => tab.id === section) ? section : null;
}

/**
 * Root route. S2's Provider follows the system colour scheme (no `colorScheme` prop). Its locale
 * is fixed to British English, the language of Beacon's copy; otherwise S2 would take the
 * browser's language, mislabel the page for screen readers and translate its own labels. The
 * RouterProvider, the same one behind the Provider's `router` prop, sends S2 link navigation
 * through the router, so links don't reload the page.
 *
 * After in-app navigation, focus moves to the new page's heading, so screen readers announce the
 * page instead of staying silent. Not on the first load (the browser handles that), and not when
 * only the hash or query changes within a page.
 */
export function AppRoot() {
  const router = useRouter();
  const isWide = useMediaQuery(WIDE_FRAME, true);
  const colorScheme = useColorSchemePreference();
  useEffect(
    () =>
      router.subscribe('onResolved', ({fromLocation, pathChanged}) => {
        if (fromLocation && pathChanged) document.getElementById(PAGE_HEADING_ID)?.focus();
      }),
    [router]
  );
  return (
    <RouterProvider navigate={(href, options) => router.navigate({...options, href})}>
      {/* The person's theme choice; none for System, which follows the device. */}
      <Provider locale="en-GB" colorScheme={colorScheme}>
        <Outlet />
        {/* Along the bottom, toasts (errors stay until dismissed) would cover the tab bar. */}
        <ToastContainer placement={isWide ? 'bottom' : 'top'} />
      </Provider>
    </RouterProvider>
  );
}

// Pages grow with their content and the window scrolls (docs/ui/layout-rules.md, rule 1). The one
// exception, a page that fills the window (a chat conversation, whose messages scroll inside it;
// from SIDE_COLUMN, the chat split view too), gets a grid exactly the window's height, with the
// page's row taking what the header, footer and tab bar leave. The wide frame, with its side
// navigation column, starts at `lg` (WIDE_FRAME).
const shell = style<{isWindowHigh: boolean}>({
  display: 'grid',
  gridTemplateAreas: {
    default: ['header', 'main', 'footer', 'tabs'],
    lg: ['header header', 'nav main', 'nav footer']
  },
  gridTemplateColumns: {
    default: ['1fr'],
    lg: ['auto', '1fr']
  },
  gridTemplateRows: {
    default: ['auto', '1fr', 'auto', 'auto'],
    lg: ['auto', '1fr', 'auto'],
    isWindowHigh: {
      default: ['auto', 'minmax(0, 1fr)', 'auto', 'auto'],
      lg: ['auto', 'minmax(0, 1fr)', 'auto']
    }
  },
  minHeight: {default: 'screen', isWindowHigh: 0},
  height: {default: 'auto', isWindowHigh: '[100dvh]'}
});

const skipLink = style({
  position: 'absolute',
  top: 8,
  insetStart: 8,
  zIndex: 2,
  paddingX: 16,
  paddingY: 8,
  borderRadius: 'full',
  backgroundColor: 'neutral',
  font: 'ui',
  // After `font`, which sets a colour of its own.
  color: 'gray-25',
  fontWeight: 'bold',
  textDecoration: 'none',
  transform: {
    default: 'translateY(-200%)',
    ':focus': 'none'
  }
});

// It may shrink below its contents' own width, as the tab bar may: the shell's one column below
// 1024px (`1fr`) is never narrower than the least width of what's in it, and the header's counts
// the brand at its full 208px beside the search field. With a logo and a long name that came to
// 356px, so at 320 the whole page scrolled sideways and the tab bar's end was cut off. Reflow at
// 320px, WCAG 1.4.10.
const header = style({
  gridArea: 'header',
  position: 'sticky',
  top: 0,
  zIndex: 1,
  display: 'flex',
  alignItems: 'center',
  gap: 16,
  height: 56,
  minWidth: 0,
  paddingX: 16,
  boxSizing: 'border-box',
  backgroundColor: 'layer-1'
});

// The organisation's logo and name, or Beacon's wordmark (OrgBrand). Below 1024px a long name gives
// way to the search field and is cut short (OrgBrand keeps the logo at its size), never pushing it
// or the header's end off screen; it never takes more than the 208 it has from 1024px.
const brand = style({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  flexShrink: {default: 1, lg: 0},
  minWidth: 0,
  maxWidth: 208,
  // Line the search field up with the content column next to the navigation.
  width: {lg: 208}
});

const headerEnd = style({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  marginStart: 'auto'
});

const navColumn = style({
  gridArea: 'nav',
  position: 'sticky',
  top: 56,
  alignSelf: 'start',
  width: 240,
  boxSizing: 'border-box',
  paddingX: 12,
  paddingBottom: 16
});

// Sticky on the grid item itself, so it stays on screen along the bottom while the page scrolls.
// It may shrink below the tabs' own width (the bar then scrolls sideways inside itself), so the
// page never does: reflow at 320px, WCAG 1.4.10.
const tabsArea = style({
  gridArea: 'tabs',
  minWidth: 0,
  position: 'sticky',
  bottom: 0,
  zIndex: 1
});

const navBadge = style({gridArea: 'badge', display: 'flex', marginStart: 8});

// The account menu's trigger is the person's initials: a 32px circle keeps them at 14px, where an
// S2 ActionButton would shrink an avatar to one line (about 18px) and its initials below 11px.
const accountButton = style({
  ...focusRing(),
  // The box the hit area is centred on.
  position: 'relative',
  display: 'flex',
  flexShrink: 0,
  // The header's last item: pushed to the far end, past the search field (which stops at 480px).
  marginStart: 'auto',
  padding: 0,
  borderStyle: 'none',
  borderRadius: 'full',
  backgroundColor: 'transparent',
  opacity: {default: 1, isPressed: 0.8}
});

// The circle is 32px, and 40px on touch screens; what can be pressed there is 44px, Beacon's size
// for custom controls on touch screens (ui/hitArea.ts). The bell is 8px away and grows by 2px too.
const accountTarget = css(hitArea(24, 44));

const mainPanel = style<{isWindowHigh: boolean}>({
  gridArea: 'main',
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  minHeight: {default: 'auto', isWindowHigh: 0},
  borderRadius: {default: 'none', lg: 'lg'},
  marginEnd: {default: 0, lg: 16}
});

/**
 * Search from anywhere: submitting opens the search page for the text, whose own field then holds
 * it, so this one empties. Blank text stays put.
 */
function HeaderSearch() {
  const navigate = useNavigate();
  const [text, setText] = useState('');
  function submit(value: string) {
    const q = normaliseSearchQuery(value);
    if (!q) return;
    setText('');
    void navigate({to: '/search', search: {q}});
  }
  return (
    <search className={style({flexGrow: 1, maxWidth: 480})}>
      <SearchField
        aria-label="Search Beacon"
        value={text}
        onChange={setText}
        onSubmit={submit}
        styles={style({width: 'full'})}
      />
    </search>
  );
}

/**
 * The app frame: a header with search, the main navigation, the current page in `main`, and the
 * server version underneath. From 1024px (WIDE_FRAME) the navigation is a side column and the
 * header has the notifications link and the account menu; below that (phones, and tablets held
 * upright), a tab bar along the bottom replaces them and the page has the whole width. Unread
 * chats and notifications show as badges, from `useUnreadCounts`.
 */
export function AppShell() {
  const pathname = useLocation({select: location => location.pathname});
  const section = sectionOf(pathname);
  const isWide = useMediaQuery(WIDE_FRAME, true);
  const isSideColumn = useMediaQuery(SIDE_COLUMN, false);
  const ownId = useCurrentUser()?.id;
  const unread = useUnreadCounts();
  const tabs = TABS.map(tab => ({...tab, badge: unreadIn(tab.id, unread)}));
  const fills = useMatches({
    select: matches =>
      matches.some(match => match.staticData.fillsWindow === true)
        ? 'always'
        : matches.some(match => match.staticData.fillsWindow === 'wide')
          ? 'wide'
          : 'never'
  });
  const fillsWindow = fills === 'always' || (fills === 'wide' && isSideColumn);
  useThemeFromAccount();
  return (
    <div
      className={shell({isWindowHigh: fillsWindow})}
      data-fills-window={fillsWindow || undefined}>
      <a href={`#${PAGE_HEADING_ID}`} className={skipLink}>
        Skip to content
      </a>
      <header className={header}>
        <div className={brand}>
          <OrgBrand />
        </div>
        <HeaderSearch />
        {isWide && (
          <div className={headerEnd}>
            <NotificationsLink
              count={unread.notifications}
              isCurrent={section === '/notifications'}
            />
            <AccountMenu />
          </div>
        )}
      </header>
      {isWide && (
        <nav aria-label="Main" className={navColumn}>
          <MainNav selectedRoute={section} unread={unread} />
        </nav>
      )}
      <Provider
        background="layer-2"
        elementType="main"
        styles={mainPanel({isWindowHigh: fillsWindow})}>
        <Outlet />
      </Provider>
      <div className={style({gridArea: 'footer'})}>
        <VersionFooter />
      </div>
      {!isWide && (
        <div className={tabsArea}>
          <TabBar aria-label="Main" items={tabs} selectedId={tabOf(pathname, ownId)} />
        </div>
      )}
    </div>
  );
}

function MainNav({selectedRoute, unread}: {selectedRoute: string; unread: UnreadCounts}) {
  const isAdmin = isAdminRole(useCurrentUser()?.orgRole);
  const overview = useModerationOverview().data;
  // Owners and admins have Reports as one of Admin's tabs, not as a section of its own...
  const hasReports = moderatesAnything(overview) && !isAdmin;
  const sections = SECTIONS.filter(section =>
    'isAdminOnly' in section ? isAdmin : 'isForModerators' in section ? hasReports : true
  );
  // ...so on its pages they're in Admin.
  const selected = isAdmin && selectedRoute === '/moderation' ? '/admin' : selectedRoute;
  // S2 marks the item whose href matches, and Admin's href is its first page, not its section.
  const current = SECTIONS.find(section => section.id === selected)?.href ?? selected;
  // Reports counts the cases waiting for a decision, and so does Admin, where owners and admins
  // find Reports; the others count what's unread.
  const openCases = overview?.openCases ?? 0;
  const countIn = (id: string) =>
    id === '/moderation' || id === '/admin' ? openCases : unreadIn(id, unread);
  const countsIn = (id: string) =>
    id === '/moderation' ? 'open' : id === '/admin' ? openReports(openCases) : undefined;
  return (
    <SideNav aria-label="Main" selectedRoute={current}>
      {sections.map(({id, href, label, Icon}) => (
        <SideNavItem key={id} id={id} href={href} textValue={label}>
          <SideNavItemContent>
            <SideNavItemLink>
              <Icon />
              {/* S2 names the link by this text alone, so the unread count goes inside it. */}
              <Text>
                <LabelWithUnread label={label} count={countIn(id)} counts={countsIn(id)} />
              </Text>
              <UnreadBadge count={countIn(id)} className={navBadge} />
            </SideNavItemLink>
          </SideNavItemContent>
        </SideNavItem>
      ))}
    </SideNav>
  );
}

/** The signed-in person's menu: their profile, saved posts and settings, and signing out. */
function AccountMenu() {
  const user = useCurrentUser();
  const signOut = useSignOut();
  return (
    <MenuTrigger align="end">
      {/* Their photo, or their initials on their own Spectrum colour. */}
      <AriaButton
        aria-label="Account"
        className={renderProps => `${accountButton(renderProps)} ${accountTarget}`}>
        <PersonAvatar name={user?.displayName ?? ''} id={user?.id} photo={user?.photo ?? null} />
      </AriaButton>
      <Menu
        onAction={key => {
          // A post waiting for its files asks first.
          if (key === 'sign-out') signOutWhenReady(() => signOut.mutate());
        }}>
        <MenuSection>
          {user && (
            <Header>
              <Heading>{user.displayName}</Heading>
              <Text slot="description">{user.email}</Text>
            </Header>
          )}
          {user && (
            <MenuItem id="profile" href={personHref(user.id)}>
              Profile
            </MenuItem>
          )}
          <MenuItem id="saved" href="/saved">
            Saved
          </MenuItem>
          <MenuItem id="settings" href="/settings/profile">
            Settings
          </MenuItem>
        </MenuSection>
        <MenuSection>
          <MenuItem id="sign-out">Sign out</MenuItem>
        </MenuSection>
      </Menu>
    </MenuTrigger>
  );
}
