import {css, focusRing, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {Link} from 'react-aria-components';
import {hitArea} from '../ui/hitArea' with {type: 'macro'};
import {metaFont} from '../ui/meta' with {type: 'macro'};
import {appVersion} from './version';

// Metadata, as a link: Geist Mono at a fixed 12px in the metadata grey, like the footer's text
// when signed out, underlined on hover and keyboard focus. S2's standalone Link sets its own font
// (bold Switzer at 14px), so it's a React Aria link styled here.
const link = style({
  ...focusRing(),
  ...metaFont(),
  // The box the hit area is centred on.
  position: 'relative',
  borderRadius: 'sm',
  color: {default: 'gray-700', isHovered: 'gray-900', forcedColors: 'LinkText'},
  textDecoration: {default: 'none', isHovered: 'underline', isFocusVisible: 'underline'},
  disableTapHighlight: true
});

// What you can press is at least 24px square, 44px on touch screens (ui/hitArea.ts).
const target = css(hitArea(24, 44));

interface VersionLinkProps {
  /** The version to show; the app's own by default. The footer shows the server's. */
  version?: string;
  /** The build's commit, as /api/health reports it. The first seven characters are shown. */
  commit?: string;
}

/**
 * "Beacon 0.0.4", the running version, as a link to the What's new page, in the metadata type.
 * With the build's commit it reads "Beacon 0.0.4 · abc1234", which tells builds of one version
 * apart (a develop build on staging keeps the last release's number). Screen readers hear where
 * it leads: "Beacon 0.0.4, build abc1234, what's new". It carries only the version; the changelog
 * loads with the page.
 */
export function VersionLink({version = appVersion, commit}: VersionLinkProps) {
  const build = commit?.trim().slice(0, 7);
  return (
    <Link
      href="/changelog"
      className={renderProps => `${link(renderProps)} ${target}`}
      aria-label={
        build
          ? `Beacon ${version}, build ${build}, what's new`
          : `Beacon ${version}, what's new`
      }>
      {build ? `Beacon ${version} · ${build}` : `Beacon ${version}`}
    </Link>
  );
}
