import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useQuery} from '@tanstack/react-query';
import {VersionLink} from '../changelog/VersionLink';
import {DeploymentLink} from '../deployment/DeploymentLink';
import {isAdminRole, sessionQuery} from '../lib/session';
import {useHealth} from '../lib/useHealth';
import {metaFont} from '../ui/meta' with {type: 'macro'};

// Metadata: Geist Mono at a fixed 12px, which doesn't grow with S2's touch scale.
const footer = style({
  ...metaFont(),
  color: 'gray-700',
  paddingX: 16,
  paddingY: 12,
  display: 'flex',
  flexWrap: 'wrap',
  columnGap: 16,
  rowGap: 4
});

/**
 * Shows `Beacon <version> · <commit>` for the running server, and nothing until it answers. For
 * someone signed in, it's a link to What's new. The sign-in and setup screens keep it as text,
 * since that page is inside the app frame. Owners and admins also get a link to the Current
 * deployment page (Nunki). The session is read from the cache that the route guards fill, without
 * asking the server.
 */
export function VersionFooter() {
  const {data} = useHealth();
  const session = useQuery({...sessionQuery, enabled: false}).data;
  const signedIn = session !== undefined;
  if (!data) return null;
  const commit = data.commit.trim().slice(0, 7);
  return (
    <footer className={footer}>
      {signedIn ? (
        <VersionLink version={data.version} commit={commit} />
      ) : (
        `${data.name} ${data.version}${commit ? ` · ${commit}` : ''}`
      )}
      {isAdminRole(session?.user.orgRole) && <DeploymentLink />}
    </footer>
  );
}
