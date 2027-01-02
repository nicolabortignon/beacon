import {
  Button,
  SideNav,
  SideNavItem,
  SideNavItemContent,
  SideNavItemLink,
  Text
} from '@react-spectrum/s2';
import BookmarkIcon from '@react-spectrum/s2/icons/Bookmark';
import ContrastIcon from '@react-spectrum/s2/icons/Contrast';
import DeviceDesktopMobileIcon from '@react-spectrum/s2/icons/DeviceDesktopMobile';
import PeopleIcon from '@react-spectrum/s2/icons/People';
import ReportAbuseIcon from '@react-spectrum/s2/icons/ReportAbuse';
import SettingsIcon from '@react-spectrum/s2/icons/Settings';
import UserIcon from '@react-spectrum/s2/icons/User';
import UserEditIcon from '@react-spectrum/s2/icons/UserEdit';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {LinkProps} from 'react-aria-components';
import {PageLayout} from '../app/PageLayout';
import {signOutWhenReady} from '../lib/beforeSignOut';
import {personHref} from '../lib/links';
import {moderatesAnything, useModerationOverview} from '../lib/moderation';
import {isAdminRole, useCurrentUser} from '../lib/session';
import {useSignOut} from '../lib/useSignOut';
import {metaFont} from '../ui/meta' with {type: 'macro'};
import {PersonAvatar} from '../ui/PersonAvatar';
import {LabelWithUnread, openReports, UnreadBadge} from '../ui/unread';

const who = style({display: 'flex', alignItems: 'center', gap: 16});

const name = style({font: 'title', color: 'heading', margin: 0});

const jobTitle = style({font: 'body', color: 'body', margin: 0});

// Metadata: Geist Mono at a fixed 12px.
const email = style({
  ...metaFont(),
  color: 'gray-700',
  margin: 0,
  marginTop: 4
});

// A count beside a link (the open cases on Reports, or on Admin), where the side navigation shows
// it.
const badge = style({gridArea: 'badge', display: 'flex', marginStart: 8});

interface MeLink {
  href: NonNullable<LinkProps['href']>;
  label: string;
  Icon: typeof UserIcon;
  /** The open cases, on Reports or (for owners and admins) on Admin. */
  open?: number;
  /** What `open` counts, for screen readers: "open", or "open reports" on Admin. */
  counts?: string;
}

/**
 * The Me tab on narrow screens, like the mobile app's Me screen: who is signed in, links to what
 * the side navigation and the account menu offer on wide screens (and their saved posts), and
 * signing out.
 */
export function MePage() {
  const user = useCurrentUser();
  const signOut = useSignOut();
  const overview = useModerationOverview().data;
  // As the account menu does: a post still waiting for its uploads asks first.
  const signOutNow = () => signOutWhenReady(() => signOut.mutate());

  const links: MeLink[] = [];
  if (user) links.push({href: personHref(user.id), label: 'Profile', Icon: UserIcon});
  links.push(
    {href: '/saved', label: 'Saved', Icon: BookmarkIcon},
    {href: '/settings/profile', label: 'Edit profile', Icon: UserEditIcon},
    {href: '/people', label: 'People', Icon: PeopleIcon},
    {href: '/settings/security', label: 'Signed-in devices', Icon: DeviceDesktopMobileIcon},
    {href: '/settings/options', label: 'Options', Icon: ContrastIcon}
  );
  const open = overview?.openCases ?? 0;
  // Owners and admins find Reports under Admin, as the side navigation has it, so Admin carries
  // the open cases for them.
  if (isAdminRole(user?.orgRole)) {
    const counts = openReports(open);
    links.push({href: '/admin/people', label: 'Admin', Icon: SettingsIcon, open, counts});
  } else if (moderatesAnything(overview)) {
    links.push({href: '/moderation', label: 'Reports', Icon: ReportAbuseIcon, open});
  }

  return (
    <PageLayout title="Me" width="form">
      {user && (
        <div className={who}>
          {/* Their photo, or their initials on their own Spectrum colour. */}
          <PersonAvatar name={user.displayName} id={user.id} photo={user.photo} size="L" />
          <div>
            <p className={name}>{user.displayName}</p>
            {user.jobTitle && <p className={jobTitle}>{user.jobTitle}</p>}
            <p className={email}>{user.email}</p>
          </div>
        </div>
      )}
      <nav aria-label="Your account">
        <SideNav aria-label="Your account" selectedRoute="">
          {links.map(({href, label, Icon, open = 0, counts = 'open'}) => (
            <SideNavItem key={href} id={href} href={href} textValue={label}>
              <SideNavItemContent>
                <SideNavItemLink>
                  <Icon />
                  <Text>
                    <LabelWithUnread label={label} count={open} counts={counts} />
                  </Text>
                  <UnreadBadge count={open} className={badge} />
                </SideNavItemLink>
              </SideNavItemContent>
            </SideNavItem>
          ))}
        </SideNav>
      </nav>
      <div>
        <Button variant="secondary" onPress={signOutNow} isPending={signOut.isPending}>
          Sign out
        </Button>
      </div>
    </PageLayout>
  );
}
