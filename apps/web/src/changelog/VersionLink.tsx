import {Link, type LinkProps} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {appVersion} from './version';

// Metadata: Geist Mono at a fixed 12px, in the link's colour.
const commitText = style({
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  fontWeight: 'normal'
});

interface VersionLinkProps extends Pick<LinkProps, 'styles'> {
  /** The version to show; the app's own by default. The footer shows the server's. */
  version?: string;
  /** The build's commit, as /api/health reports it. The first seven characters are shown. */
  commit?: string;
}

/**
 * "Beacon 0.0.4", the running version, as a quiet link to the What's new page, for the navigation
 * or the Me page. With the build's commit it reads "Beacon 0.0.4 · abc1234", which tells builds of
 * one version apart (a develop build on staging keeps the last release's number). Screen readers
 * hear where it leads: "Beacon 0.0.4, build abc1234, what's new". It carries only the version; the
 * changelog loads with the page.
 */
export function VersionLink({version = appVersion, commit, styles}: VersionLinkProps) {
  const build = commit?.trim().slice(0, 7);
  return (
    <Link
      href="/changelog"
      isStandalone
      isQuiet
      variant="secondary"
      styles={styles}
      aria-label={
        build
          ? `Beacon ${version}, build ${build}, what's new`
          : `Beacon ${version}, what's new`
      }>
      {`Beacon ${version}`}
      {build && (
        <>
          {' · '}
          <span className={commitText}>{build}</span>
        </>
      )}
    </Link>
  );
}
