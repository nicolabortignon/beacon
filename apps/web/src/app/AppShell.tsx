import {
  ActionButton,
  Avatar,
  DialogTrigger,
  Header,
  Heading,
  Menu,
  MenuItem,
  MenuSection,
  MenuTrigger,
  Popover,
  Provider,
  SearchField,
  SideNav,
  SideNavItem,
  SideNavItemContent,
  SideNavItemLink,
  Text,
  ToastContainer
} from '@react-spectrum/s2';
import ChatIcon from '@react-spectrum/s2/icons/Chat';
import HomeIcon from '@react-spectrum/s2/icons/Home';
import MenuHamburgerIcon from '@react-spectrum/s2/icons/MenuHamburger';
import PeopleIcon from '@react-spectrum/s2/icons/People';
import SettingsIcon from '@react-spectrum/s2/icons/Settings';
import UserGroupIcon from '@react-spectrum/s2/icons/UserGroup';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {
  type NavigateOptions,
  Outlet,
  type ToOptions,
  useLocation,
  useRouter
} from '@tanstack/react-router';
import {useEffect, useState} from 'react';
import {RouterProvider} from 'react-aria-components';
import {signOutWhenReady} from '../lib/beforeSignOut';
import {
  type ExternalHref,
  type GroupHref,
  type HashtagHref,
  type MediaHref,
  type PersonHref,
  type PostHref,
  personHref
} from '../lib/links';
import {isAdminRole, useCurrentUser} from '../lib/session';
import {useSignOut} from '../lib/useSignOut';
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
      | HashtagHref
      | ExternalHref
      | MediaHref
      | `mailto:${string}`;
    routerOptions: Omit<NavigateOptions, keyof ToOptions | 'href'>;
  }
}

const SECTIONS = [
  {id: '/', href: '/', label: 'Home', Icon: HomeIcon},
  {id: '/groups', href: '/groups', label: 'Groups', Icon: UserGroupIcon},
  {id: '/chat', href: '/chat', label: 'Chat', Icon: ChatIcon},
  {id: '/people', href: '/people', label: 'People', Icon: PeopleIcon},
  {id: '/admin', href: '/admin/people', label: 'Admin', Icon: SettingsIcon, isAdminOnly: true}
] as const;

/** The top-level section a path belongs to, e.g. "/groups/42" → "/groups". */
function sectionOf(pathname: string): string {
  return `/${pathname.split('/')[1] ?? ''}`;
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
  useEffect(
    () =>
      router.subscribe('onResolved', ({fromLocation, pathChanged}) => {
        if (fromLocation && pathChanged) document.getElementById(PAGE_HEADING_ID)?.focus();
      }),
    [router]
  );
  return (
    <RouterProvider navigate={(href, options) => router.navigate({...options, href})}>
      <Provider locale="en-GB">
        <Outlet />
        <ToastContainer placement="bottom" />
      </Provider>
    </RouterProvider>
  );
}

const shell = style({
  display: 'grid',
  gridTemplateAreas: {
    default: ['header', 'main', 'footer'],
    md: ['header header', 'nav main', 'nav footer']
  },
  gridTemplateColumns: {
    default: ['1fr'],
    md: ['auto', '1fr']
  },
  gridTemplateRows: ['auto', '1fr', 'auto'],
  minHeight: 'screen'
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
  color: 'gray-25',
  font: 'ui',
  fontWeight: 'bold',
  textDecoration: 'none',
  transform: {
    default: 'translateY(-200%)',
    ':focus': 'none'
  }
});

const header = style({
  gridArea: 'header',
  position: 'sticky',
  top: 0,
  zIndex: 1,
  display: 'flex',
  alignItems: 'center',
  gap: 16,
  height: 56,
  paddingX: 16,
  boxSizing: 'border-box',
  backgroundColor: 'layer-1'
});

const brand = style({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  flexShrink: 0,
  // Line the search field up with the content column next to the navigation.
  width: {md: 208}
});

const wordmark = style({font: 'title-lg', color: 'heading'});

const navColumn = style({
  gridArea: 'nav',
  display: {default: 'none', md: 'block'},
  position: 'sticky',
  top: 56,
  alignSelf: 'start',
  width: 240,
  boxSizing: 'border-box',
  paddingX: 12,
  paddingBottom: 16
});

const mainPanel = style({
  gridArea: 'main',
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  borderRadius: {default: 'none', md: 'lg'},
  marginEnd: {default: 0, md: 16}
});

/**
 * The app frame: a header with search and the account menu, the main navigation (a side column
 * from 768px, an overlay opened from the header below that), the current page in `main`, and the
 * server version underneath.
 */
export function AppShell() {
  const pathname = useLocation({select: location => location.pathname});
  const section = sectionOf(pathname);
  return (
    <div className={shell}>
      <a href={`#${PAGE_HEADING_ID}`} className={skipLink}>
        Skip to content
      </a>
      <header className={header}>
        <div className={brand}>
          <NavigationOverlay pathname={pathname} selectedRoute={section} />
          <span className={wordmark}>Beacon</span>
        </div>
        <search className={style({flexGrow: 1, maxWidth: 480})}>
          <SearchField aria-label="Search Beacon" styles={style({width: 'full'})} />
        </search>
        <AccountMenu />
      </header>
      <nav aria-label="Main" className={navColumn}>
        <MainNav selectedRoute={section} />
      </nav>
      <Provider background="layer-2" elementType="main" styles={mainPanel}>
        <Outlet />
      </Provider>
      <div className={style({gridArea: 'footer'})}>
        <VersionFooter />
      </div>
    </div>
  );
}

function MainNav({selectedRoute}: {selectedRoute: string}) {
  const isAdmin = isAdminRole(useCurrentUser()?.orgRole);
  const sections = SECTIONS.filter(section => !('isAdminOnly' in section) || isAdmin);
  return (
    <SideNav aria-label="Main" selectedRoute={selectedRoute}>
      {sections.map(({id, href, label, Icon}) => (
        <SideNavItem key={id} id={id} href={href} textValue={label}>
          <SideNavItemContent>
            <SideNavItemLink>
              <Icon />
              <Text>{label}</Text>
            </SideNavItemLink>
          </SideNavItemContent>
        </SideNavItem>
      ))}
    </SideNav>
  );
}

/** Below 768px the side column is hidden and the navigation opens from the header instead. */
function NavigationOverlay({pathname, selectedRoute}: {pathname: string; selectedRoute: string}) {
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(false);

  // The overlay belongs to the page it was opened on, so any change of page closes it, Back and
  // Forward included. Resetting while rendering (not in an effect) means it never shows, even for
  // a frame, on the new page.
  const [page, setPage] = useState(pathname);
  if (page !== pathname) {
    setPage(pathname);
    setIsOpen(false);
  }

  return (
    <div className={style({display: {default: 'contents', md: 'none'}})}>
      <DialogTrigger isOpen={isOpen} onOpenChange={setIsOpen}>
        <ActionButton isQuiet aria-label="Open navigation">
          <MenuHamburgerIcon />
        </ActionButton>
        <Popover aria-label="Navigation" placement="bottom start" hideArrow>
          {/* Choosing a section closes the overlay, even when it's the page already open. */}
          <RouterProvider
            navigate={(href, options) => {
              setIsOpen(false);
              void router.navigate({...options, href});
            }}>
            <MainNav selectedRoute={selectedRoute} />
          </RouterProvider>
        </Popover>
      </DialogTrigger>
    </div>
  );
}

/** The signed-in person's menu: their profile, their settings and signing out. */
function AccountMenu() {
  const user = useCurrentUser();
  const signOut = useSignOut();
  return (
    <MenuTrigger align="end">
      <ActionButton isQuiet aria-label="Account" styles={style({marginStart: 'auto'})}>
        {/* Beacon has no profile photos yet, so S2's empty avatar stands in for one. */}
        <Avatar alt="" />
      </ActionButton>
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
