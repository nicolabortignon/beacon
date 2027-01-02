import type {UserSummary} from '@beacon/core';
import {Content, Dialog, DialogTrigger, Heading} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {engagementApi} from '../../lib/engagementApi';
import {formatDateTime, formatRelativeTime} from '../../lib/format';
import {MetaButton} from '../../ui/MetaButton';
import {PersonAvatarGroup} from '../../ui/PersonAvatarGroup';
import {PeopleList} from './PeopleList';
import {metadataText} from './styles';

export interface SeenByProps {
  postId: string;
  /** People other than the author who have seen the post. */
  count: number;
  /** Whether the reader may see who (`post.viewer.canSeeSeenBy`). */
  canSeeList: boolean;
  /**
   * The last people to see it, newest first (`postFaces(post).seenBy`), shown before the text
   * when the reader may see who.
   */
  people: readonly UserSummary[];
}

// The faces, then the text, centred on one another.
const withFaces = style({display: 'inline-flex', alignItems: 'center', gap: 4});

/**
 * "Seen by 3": a button that lists who, for the post's author and the group's admins and
 * moderators, led by the faces of the last people to see it; plain text, with no faces, for
 * everyone else. Nothing until someone has seen the post. The faces are decorative: the button's
 * name stays its text, as the list it opens names everyone.
 */
export function SeenBy({postId, count, canSeeList, people}: SeenByProps) {
  if (count === 0) return null;
  const text = `Seen by ${count.toLocaleString('en-GB')}`;
  if (!canSeeList) return <span className={metadataText}>{text}</span>;
  return (
    <DialogTrigger>
      <MetaButton styles={people.length > 0 ? withFaces : undefined}>
        {people.length > 0 && (
          <PersonAvatarGroup
            people={people.map(person => ({
              id: person.id,
              name: person.displayName,
              photo: person.photo
            }))}
          />
        )}
        {text}
      </MetaButton>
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
