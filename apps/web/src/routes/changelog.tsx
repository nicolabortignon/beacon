import {PageLayout} from '../app/PageLayout';
import {ReleaseList} from '../changelog/ReleaseList';
import {releases} from '../changelog/releases';
import {appVersion} from '../changelog/version';

/**
 * What's new: every release, newest first, with the running version marked. The running version
 * is always the newest release (the changelog and the version come from the same build), so the
 * page opens with it right under the heading.
 */
export function ChangelogPage() {
  return (
    <PageLayout
      title="What's new"
      description="Each release of Beacon, newest first, with its highlights and all its changes."
      isNarrow>
      <ReleaseList releases={releases} currentVersion={appVersion} />
    </PageLayout>
  );
}
