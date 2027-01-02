import {Content, Dialog, DialogTrigger, Heading} from '@react-spectrum/s2';
import {engagementApi} from '../../lib/engagementApi';
import {formatDateTime, formatRelativeTime} from '../../lib/format';
import {MetaButton} from '../../ui/MetaButton';
import {PeopleList} from './PeopleList';
import {metadataText} from './styles';

export interface SeenByProps {
  postId: string;
  /** People other than the author who have seen the post. */
  count: number;
  /** Whether the reader may see who (`post.viewer.canSeeSeenBy`). */
  canSeeList: boolean;
}

/**
 * "Seen by 3": a button that lists who, for the post's author and the group's admins and
 * moderators; plain text for everyone else. Nothing until someone has seen the post.
 */
export function SeenBy({postId, count, canSeeList}: SeenByProps) {
  if (count === 0) return null;
  const text = `Seen by ${count.toLocaleString('en-GB')}`;
  if (!canSeeList) return <span className={metadataText}>{text}</span>;
  return (
    <DialogTrigger>
      <MetaButton>{text}</MetaButton>
      <Dialog isDismissible size="M">
        <Heading slot="title">{text}</Heading>
        <Content>
          <PeopleList
            label="People who have seen this post"
            queryKey={['seen-by', postId]}
            fetchPage={(cursor, signal) => engagementApi.seenBy(postId, {cursor}, signal)}
            person={entry => entry.user}
            detail={entry => (
              <time dateTime={entry.seenAt} title={formatDateTime(entry.seenAt)} className={metadataText}>
                {formatRelativeTime(entry.seenAt)}
              </time>
            )}
            empty="Nobody has seen this post yet."
          />
        </Content>
      </Dialog>
    </DialogTrigger>
  );
}
