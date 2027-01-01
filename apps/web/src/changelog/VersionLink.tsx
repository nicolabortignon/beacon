import {Link, type LinkProps} from '@react-spectrum/s2';
import {appVersion} from './version';

/**
 * "Beacon 0.0.4", the running version, as a quiet link to the What's new page, for the navigation
 * or the Me page. Screen readers hear where it leads: "Beacon 0.0.4, what's new". It carries only
 * the version; the changelog loads with the page.
 */
export function VersionLink({styles}: Pick<LinkProps, 'styles'>) {
  return (
    <Link
      href="/changelog"
      isStandalone
      isQuiet
      variant="secondary"
      styles={styles}
      aria-label={`Beacon ${appVersion}, what's new`}>
      {`Beacon ${appVersion}`}
    </Link>
  );
}
