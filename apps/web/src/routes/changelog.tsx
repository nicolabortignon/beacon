import {PageLayout} from '../app/PageLayout';
import {ReleaseList} from '../changelog/ReleaseList';
import {releases} from '../changelog/releases';
import {appVersion} from '../changelog/version';
import {useHealth} from '../lib/useHealth';

/**
 * What's new: every release, newest first, with the running version marked. The running version
 * is always the newest release (the changelog and the version come from the same build), so the
 * page opens with it right under the heading. Its commit comes from the server's health answer,
 * which the app frame's footer has usually fetched already. Release notes are reading: one
 * column, with nothing beside them.
 */
export function ChangelogPage() {
  const {data: health} = useHealth();
  return (
    <PageLayout
      title="What's new"
      description="Each release of Beacon, newest first, with its highlights and all its changes."
      width="reading">
      <ReleaseList releases={releases} currentVersion={appVersion} currentCommit={health?.commit} />
    </PageLayout>
  );
}
