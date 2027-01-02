/**
 * Page skeletons: a page's header and body in the shapes they will have, while its data loads
 * (playbook §4.2), in place of a centred spinner. The router shows them for the group, post and
 * profile pages while it waits (router.tsx), and the pages themselves while their query is
 * pending.
 *
 * - S2 gap: S2 1.9.0 has `Skeleton`, which turns `Text` and icons into shimmering, inert boxes (as
 *   `FeedSkeleton` in posts/Feed.tsx uses it), but no page skeleton, and its `Heading`, `Tabs`,
 *   `Button`, `ActionButton` and `LabeledValue` don't render as placeholders. So headings, tabs,
 *   buttons and details are `Text` (and icon) placeholders in boxes the size of the real ones.
 * - Composes: S2 `Skeleton`, `Text` and the buttons' own S2 icons; React Aria `VisuallyHidden`;
 *   Beacon's `PageHeading`, `PageLayout` and `PersonAvatar` (grey initials, without a name or a
 *   photo, where the person's circle will be).
 * - Tokens: the real pages' own: page padding 16/32 and gaps, `heading-xl`, `title`, `title-lg`,
 *   `ui`, `body`, Beacon's metadata size (`metaFont()`, Geist Mono 12/16), tabs 48px high, the
 *   post card's 16px padding, `lg` radius and `gray-200` border, and S2's size M buttons: 32px
 *   high (40px on touch screens), `pill` or `edge-to-text` padding, `text-to-visual` gap.
 * - Buttons: a place is kept for the buttons the reader will have, where the skeleton can tell or
 *   nearly every reader has them: a post's menu (everyone's), a post page's "More from" its
 *   group, on a profile Message, or Edit profile and Saved posts on the reader's own (the route
 *   says whose it is), and a post's Like (with its reaction picker) and Comment. Those two are for
 *   the group's members, who are nearly every reader of a post (it reached them through their
 *   feed or a notification); a non-member reading an open group won't have them. A group's Join,
 *   Ask to join or menu, and its new post box, depend on the reader's membership and role, which
 *   only the group's data says, so they get none. The header's buttons sit beside the name on
 *   wide screens, where they move nothing; on a phone, whether they wrap below it depends on the
 *   name.
 * - Behaviour: each page has one `role="status"` line, which is its level-1 heading's text
 *   ("Loading group…"): the heading keeps a name when it has focus, and screen readers hear the
 *   wait once. Every placeholder is hidden from them and inert. Sizes follow the real layout, so
 *   the header, tabs and buttons don't move when the content arrives (on a phone, a group's
 *   buttons that wrap below a long name still can).
 * - Exit: an S2 page or heading skeleton, or S2 buttons that render as placeholders.
 */
import {Skeleton, Text} from '@react-spectrum/s2';
import BookmarkIcon from '@react-spectrum/s2/icons/Bookmark';
import ChatIcon from '@react-spectrum/s2/icons/Chat';
import CommentIcon from '@react-spectrum/s2/icons/Comment';
import EditIcon from '@react-spectrum/s2/icons/Edit';
import EmojiIcon from '@react-spectrum/s2/icons/Emoji';
import MoreIcon from '@react-spectrum/s2/icons/More';
import ThumbUpIcon from '@react-spectrum/s2/icons/ThumbUp';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {ReactNode} from 'react';
import {VisuallyHidden} from 'react-aria-components';
import {DocumentTitle} from '../app/DocumentTitle';
import {PageHeading} from '../app/PageHeading';
import {PageLayout} from '../app/PageLayout';
import {useCurrentUser} from '../lib/session';
import {metaFont} from './meta' with {type: 'macro'};
import {PersonAvatar} from './PersonAvatar';

const page = style<{isProfile?: boolean}>({
  display: 'flex',
  flexDirection: 'column',
  gap: {default: 24, isProfile: 32},
  width: 'full',
  maxWidth: 960,
  padding: {default: 16, md: 32},
  boxSizing: 'border-box'
});

const heading = style({font: 'heading-xl', color: 'heading', margin: 0});

// Beacon's metadata: Geist Mono at a fixed 12px.
const meta = style({...metaFont(), margin: 0});

/** A shimmering line as long as `children`, hidden from screen readers. */
function Placeholder({children}: {children: string}) {
  return (
    <span aria-hidden="true">
      <Skeleton isLoading>
        <Text>{children}</Text>
      </Skeleton>
    </span>
  );
}

// A size M button's box, as S2 draws it: 32px high and at least 32px wide (40px on touch screens),
// with a `Button`'s pill padding and bold label, a quiet `ActionButton`'s padding and medium
// label, or an icon button's square.
const buttonBox = style<{kind: 'button' | 'action' | 'icon'}>({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  boxSizing: 'border-box',
  height: 32,
  minWidth: 32,
  paddingX: {kind: {button: 'pill', action: 'edge-to-text', icon: 0}},
  columnGap: 'text-to-visual',
  font: 'ui',
  fontWeight: {kind: {button: 'bold', action: 'medium', icon: 'medium'}}
});

/**
 * The place of an S2 button at size M (`kind`: a `Button`, a quiet `ActionButton`, or an icon
 * button such as `ActionMenu`): its box, with its icon and label shimmering where they will be.
 * Hidden from screen readers.
 */
function ButtonPlaceholder({
  kind,
  icon,
  label
}: {
  kind: 'button' | 'action' | 'icon';
  icon?: ReactNode;
  label?: string;
}) {
  return (
    <span aria-hidden="true" data-placeholder={kind} className={buttonBox({kind})}>
      <Skeleton isLoading>
        {icon}
        {label && <Text>{label}</Text>}
      </Skeleton>
    </span>
  );
}

/**
 * A loading page's level-1 heading text: the page's one status line for screen readers
 * ("Loading group…"), and on screen a placeholder as long as `placeholder`, where the real heading
 * will be.
 */
export function LoadingHeadingText({status, placeholder}: {status: string; placeholder: string}) {
  return (
    <>
      <VisuallyHidden elementType="span" role="status">
        {status}
      </VisuallyHidden>
      <Placeholder>{placeholder}</Placeholder>
    </>
  );
}

const postCard = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  padding: 16,
  borderRadius: 'lg',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-200',
  backgroundColor: 'layer-2'
});

// The post's own actions, as PostEngagement lays them out: a line above, then Like with its
// reaction picker, and Comment.
const postActions = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
  paddingTop: 4,
  borderTopWidth: 1,
  borderBottomWidth: 0,
  borderStartWidth: 0,
  borderEndWidth: 0,
  borderStyle: 'solid',
  borderColor: 'gray-200'
});

/**
 * Posts on their way, shaped like `PostCard`: author, time and the post's menu, a few lines, and
 * Like and Comment.
 */
export function PostPlaceholders({count = 1}: {count?: number}) {
  return (
    <div aria-hidden="true" className={style({display: 'flex', flexDirection: 'column', gap: 16})}>
      {Array.from({length: count}, (_, index) => (
        <div key={index} className={postCard}>
          <div className={style({display: 'flex', alignItems: 'start', gap: 12})}>
            <PersonAvatar name="" photo={null} />
            <div
              className={style({
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                flexGrow: 1,
                minWidth: 0
              })}>
              <p className={style({font: 'ui', margin: 0})}>
                <Placeholder>Author name in Group name</Placeholder>
              </p>
              <p className={meta}>
                <Placeholder>3 hours ago</Placeholder>
              </p>
            </div>
            {/* The post's actions menu: every reader has it, for their own settings. */}
            <ButtonPlaceholder kind="icon" icon={<MoreIcon />} />
          </div>
          <p className={style({font: 'body', margin: 0})}>
            <Placeholder>
              A few lines of a post that is on its way. A few more words of the post that is on its
              way.
            </Placeholder>
          </p>
          <div className={postActions}>
            <span className={style({display: 'flex', alignItems: 'center', gap: 2})}>
              <ButtonPlaceholder kind="action" icon={<ThumbUpIcon />} label="Like" />
              <ButtonPlaceholder kind="icon" icon={<EmojiIcon />} />
            </span>
            <ButtonPlaceholder kind="action" icon={<CommentIcon />} label="Comment" />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * The post page's content while it loads (routes/post.tsx): the post, then the button to more
 * posts from its group.
 */
export function PostPagePlaceholders() {
  return (
    <>
      <PostPlaceholders />
      <div>
        <ButtonPlaceholder kind="button" label="More from the group" />
      </div>
    </>
  );
}

/** The group page (routes/group.tsx) while it loads: name, facts, tabs and its first posts. */
export function GroupPageSkeleton() {
  return (
    <div className={page({})}>
      <DocumentTitle page="Group" />
      <div>
        <PageHeading styles={heading}>
          <LoadingHeadingText status="Loading group…" placeholder="The group’s name" />
        </PageHeading>
        <p className={`${meta} ${style({marginTop: 8})}`}>
          <Placeholder>Open group · 24 members</Placeholder>
        </p>
      </div>
      <div>
        <div
          aria-hidden="true"
          className={style({display: 'flex', alignItems: 'center', gap: 32, height: 48})}>
          {['Posts', 'About', 'Members'].map(tab => (
            <span key={tab} className={style({font: 'ui'})}>
              <Placeholder>{tab}</Placeholder>
            </span>
          ))}
        </div>
        {/* S2's tab panel sits 4px below the tabs; the group's panel adds 24. */}
        <div className={style({marginTop: 4, paddingTop: 24, maxWidth: 720})}>
          <PostPlaceholders count={2} />
        </div>
      </div>
    </div>
  );
}

/**
 * The post page (routes/post.tsx) while it loads. The page renders the same inside its own
 * `PageLayout`, so its heading, which has focus after navigating, stays the same element.
 */
export function PostPageSkeleton() {
  return (
    <PageLayout
      title="Post"
      heading={<LoadingHeadingText status="Loading post…" placeholder="Post by someone" />}
      isNarrow>
      <PostPagePlaceholders />
    </PageLayout>
  );
}

const details = style({
  display: 'grid',
  gridTemplateColumns: {default: ['1fr'], sm: ['1fr', '1fr']},
  gap: 16
});

/** A `LabeledValue`'s shape: its label over its value. */
function DetailPlaceholder({label, value}: {label: string; value: string}) {
  return (
    <div className={style({display: 'flex', flexDirection: 'column', gap: 4})}>
      <p className={meta}>
        <Placeholder>{label}</Placeholder>
      </p>
      <p className={style({font: 'body', margin: 0})}>
        <Placeholder>{value}</Placeholder>
      </p>
    </div>
  );
}

/**
 * A person's profile (routes/person.tsx) while it loads: their circle, name and role, their
 * buttons, then the start of their contact details. With `personId`, the profile being loaded,
 * the reader's own shows Edit profile and Saved posts; anyone else's shows Message (which a
 * deactivated person's won't have, once it arrives).
 */
export function ProfilePageSkeleton({personId}: {personId?: string}) {
  const me = useCurrentUser();
  const isOwn = personId !== undefined && me?.id === personId;
  return (
    <div className={page({isProfile: true})}>
      <DocumentTitle page="Profile" />
      <div className={style({display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 24})}>
        <PersonAvatar name="" photo={null} size="L" />
        <div className={style({flexGrow: 1, minWidth: 0})}>
          <PageHeading styles={heading}>
            <LoadingHeadingText status="Loading profile…" placeholder="Their full name" />
          </PageHeading>
          <p className={style({font: 'title', margin: 0, marginTop: 4})}>
            <Placeholder>Job title, Department</Placeholder>
          </p>
        </div>
        {isOwn ? (
          <div className={style({display: 'flex', flexWrap: 'wrap', gap: 8})}>
            <ButtonPlaceholder kind="button" icon={<EditIcon />} label="Edit profile" />
            <ButtonPlaceholder kind="button" icon={<BookmarkIcon />} label="Saved posts" />
          </div>
        ) : (
          <ButtonPlaceholder kind="button" icon={<ChatIcon />} label="Message" />
        )}
      </div>
      <div className={style({display: 'flex', flexDirection: 'column', gap: 16})}>
        <p className={style({font: 'title-lg', margin: 0})}>
          <Placeholder>Contact and details</Placeholder>
        </p>
        <div className={details}>
          <DetailPlaceholder label="Email" value="firstname.lastname@company" />
          <DetailPlaceholder label="Joined" value="1 January 2027" />
        </div>
      </div>
    </div>
  );
}
