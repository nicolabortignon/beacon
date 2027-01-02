import {SideNav, SideNavItem, SideNavItemContent, SideNavItemLink, Text} from '@react-spectrum/s2';
import ContrastIcon from '@react-spectrum/s2/icons/Contrast';
import LockIcon from '@react-spectrum/s2/icons/Lock';
import UserIcon from '@react-spectrum/s2/icons/User';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {Outlet, useLocation} from '@tanstack/react-router';
import {pageInset} from '../ui/layout' with {type: 'macro'};

const SETTINGS = [
  {href: '/settings/profile', label: 'Profile', Icon: UserIcon},
  {href: '/settings/security', label: 'Security', Icon: LockIcon},
  {href: '/settings/options', label: 'Options', Icon: ContrastIcon}
] as const;

const layout = style({
  display: 'grid',
  gridTemplateColumns: {default: ['minmax(0, 1fr)'], lg: ['auto', 'minmax(0, 1fr)']},
  alignItems: 'start',
  gap: {default: 0, lg: 8}
});

// Above the page (below lg), the navigation's rows line up with the page's content edge, as the
// page's fields do: the page's padding (`pageInset()`, 16 and 32 from md), at the top too. Beside
// the page, it keeps 16 from the frame. Each side is written out with its lg value: a
// `paddingStart` after `paddingX` replaces paddingX's start everywhere, and one with only an `lg`
// value once left the rows flush with the frame below lg, 20px outside the content.
const nav = style({
  width: {default: 'full', lg: 200},
  boxSizing: 'border-box',
  paddingTop: pageInset().paddingX,
  paddingStart: {...pageInset().paddingX, lg: 16},
  paddingEnd: {...pageInset().paddingX, lg: 0}
});

/** Your own settings: a page per area, with their navigation beside them. */
export function SettingsLayout() {
  const pathname = useLocation({select: location => location.pathname});
  return (
    <div className={layout}>
      <nav aria-label="Settings" className={nav}>
        <SideNav aria-label="Settings" selectedRoute={pathname}>
          {SETTINGS.map(({href, label, Icon}) => (
            <SideNavItem key={href} id={href} href={href} textValue={label}>
              <SideNavItemContent>
                <SideNavItemLink>
                  <Icon />
                  <Text>{label}</Text>
                </SideNavItemLink>
              </SideNavItemContent>
            </SideNavItem>
          ))}
        </SideNav>
      </nav>
      <Outlet />
    </div>
  );
}
