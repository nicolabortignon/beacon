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
 *   Beacon's `PageHeading`, `PageLayout` and `PageColumns` (the pages' own widths and side
 *   columns, so nothing jumps sideways on arrival) and `PersonAvatar` (grey initials, without a
 *   name or a photo, where the person's circle will be).
 * - Tokens: the real pages' own: `PageLayout`'s padding, gaps and columns, `heading-xl`, `title`,
 *   `title-lg`, `ui`, `body`, Beacon's metadata size (`metaFont()`, Geist Mono 12/16), tabs 48px
 *   high, the post card's 16px padding, `lg` radius and `gray-200` border, and S2's size M
 *   buttons: 32px high (40px on touch screens), `pill` or `edge-to-text` padding,
 *   `text-to-visual` gap.
 * - Side columns: from 1280px the group's Posts tab and the post page show placeholder panels
 *   beside the posts, one above the other, and the profile its reporting line (stacked after the
 *   details below that), as their pages will: `PageColumns` lays them out. Those columns are
 *   hidden from screen readers and are no landmark. The feeds have no side column, so no
 *   placeholders for one.
 * - Buttons: a place is kept for the buttons the reader will have, where the skeleton can tell or
 *   nearly every reader has them: a post's menu (everyone's), a post page's way to its group
 *   ("More from" it under the post, or "Go to" it beside the post from 1280px), on a profile
 *   Message, or Edit profile on the reader's own (the route says whose it is; Saved is in the
 *   account menu), and a post's Like (with its reaction picker) and Comment.
 *   Those two are for the group's members, who are nearly every reader of a post (it reached them
 *   through their feed or a notification); a non-member reading an open group won't have them. A
 *   group's Join, Ask to join or menu, and its new post box, depend on the reader's membership and
 *   role, which only the group's data says, so they get none. The header's buttons sit beside the
 *   name on wide screens, where they move nothing; on a phone, whether they wrap below it depends
 *   on the name.
 * - Behaviour: each page has one `role="status"` line, which is its level-1 heading's text
 *   ("Loading group…"): the heading keeps a name when it has focus, and screen readers hear the
 *   wait once. Every placeholder is hidden from them and inert. Sizes follow the real layout, so
 *   the header, tabs and buttons don't move when the content arrives (on a phone, a group's
 *   buttons that wrap below a long name still can).
 * - Exit: an S2 page or heading skeleton, or S2 buttons that render as placeholders.
 */
import {Skeleton, Text} from '@react-spectrum/s2';
import ChatIcon from '@react-spectrum/s2/icons/Chat';
import CommentIcon from '@react-spectrum/s2/icons/Comment';
import EditIcon from '@react-spectrum/s2/icons/Edit';
import EmojiIcon from '@react-spectrum/s2/icons/Emoji';
import MoreIcon from '@react-spectrum/s2/icons/More';
import ThumbUpIcon from '@react-spectrum/s2/icons/ThumbUp';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {ReactNode} from 'react';
import {VisuallyHidden} from 'react-aria-components';
import {SIDE_COLUMN} from '../app/frame';
import {PageHeading} from '../app/PageHeading';
import {PageColumns, PageLayout} from '../app/PageLayout';
import {useCurrentUser} from '../lib/session';
import {autoColumns} from './layout' with {type: 'macro'};
import {metaFont} from './meta' with {type: 'macro'};
import {PersonAvatar} from './PersonAvatar';
import {useMediaQuery} from './useMediaQuery';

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
 * The post page's content while it loads (routes/post.tsx): the post, then below 1280px the
 * button to more posts from its group (from 1280px, the way to the group is in the side column).
 */
export function PostPagePlaceholders() {
  const isSideColumn = useMediaQuery(SIDE_COLUMN, false);
  return (
    <>
      <PostPlaceholders />
      {!isSideColumn && (
        <div>
          <ButtonPlaceholder kind="button" label="More from the group" />
        </div>
      )}
    </>
  );
}

/**
 * A panel of a side column on its way, shaped like a `PageSection`: its level-2 heading's place
 * and a few lines.
 */
function PanelPlaceholder({title, lines}: {title: string; lines: readonly string[]}) {
  return (
    <div aria-hidden="true" className={style({display: 'flex', flexDirection: 'column', gap: 16})}>
      <p className={style({font: 'title-lg', margin: 0})}>
        <Placeholder>{title}</Placeholder>
      </p>
      {lines.map(line => (
        <p key={line} className={style({font: 'body', margin: 0})}>
          <Placeholder>{line}</Placeholder>
        </p>
      ))}
    </div>
  );
}

const panelLine = style({font: 'body', margin: 0});

/**
 * What a group is about, as `GroupAside` shows it (groups/GroupAside.tsx): under `title`, its
 * description, then `link`, then privacy and who can post, then `end`.
 */
function GroupAboutPlaceholder({
  title,
  link,
  end
}: {
  title: string;
  link?: ReactNode;
  end?: ReactNode;
}) {
  return (
    <div aria-hidden="true" className={style({display: 'flex', flexDirection: 'column', gap: 16})}>
      <p className={style({font: 'title-lg', margin: 0})}>
        <Placeholder>{title}</Placeholder>
      </p>
      <p className={panelLine}>
        <Placeholder>What the group is for, in a sentence or two of its description.</Placeholder>
      </p>
      {link}
      <DetailPlaceholder label="Privacy" value="Open" />
      <DetailPlaceholder label="Who can post" value="All members" />
      {end}
    </div>
  );
}

/**
 * A group's panels beside its posts from 1280px, as `GroupAside`: what it's about, with the way to
 * its About tab, and who's in it, with the way to its Members tab.
 */
function GroupAsidePlaceholders() {
  return (
    <>
      <GroupAboutPlaceholder
        title="About"
        link={
          <p className={panelLine}>
            <Placeholder>More about this group</Placeholder>
          </p>
        }
      />
      <PanelPlaceholder title="Members" lines={['MPT +21', 'See all 24 members']} />
    </>
  );
}

/**
 * The post page's side column from 1280px while the post loads, until it says which group it's
 * in: a panel about the group, as `PostGroupAside`, with the way to it.
 */
export function PostAsidePlaceholders() {
  return (
    <GroupAboutPlaceholder
      title="The group’s name"
      end={
        <div>
          <ButtonPlaceholder kind="button" label="Go to the group" />
        </div>
      }
    />
  );
}

/**
 * The group page (routes/group.tsx) while it loads: name, facts, tabs and its first posts, with
 * the group's panels beside them from 1280px.
 */
export function GroupPageSkeleton() {
  return (
    <PageLayout
      title="Group"
      header={
        <div>
          <PageHeading styles={heading}>
            <LoadingHeadingText status="Loading group…" placeholder="The group’s name" />
          </PageHeading>
          <p className={`${meta} ${style({marginTop: 8})}`}>
            <Placeholder>Open group · 24 members</Placeholder>
          </p>
        </div>
      }>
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
        <div className={style({marginTop: 4, paddingTop: 24})}>
          <PageColumns
            aside={<GroupAsidePlaceholders />}
            asideLabel={null}
            narrowAside="hide">
            <PostPlaceholders count={2} />
          </PageColumns>
        </div>
      </div>
    </PageLayout>
  );
}

/**
 * The post page (routes/post.tsx) while it loads, with a panel about its group beside it from
 * 1280px. The page renders the same inside its own `PageLayout`, so its heading, which has focus
 * after navigating, stays the same element.
 */
export function PostPageSkeleton() {
  return (
    <PageLayout
      title="Post"
      heading={<LoadingHeadingText status="Loading post…" placeholder="Post by someone" />}
      aside={<PostAsidePlaceholders />}
      asideLabel={null}
      narrowAside="hide">
      <PostPagePlaceholders />
    </PageLayout>
  );
}

const details = style({...autoColumns(240), gap: 16});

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
 * buttons, then the start of their contact details, and their reporting line beside them from
 * 1280px (after them below that). With `personId`, the profile being loaded, the reader's own
 * shows Edit profile; anyone else's shows Message (which a deactivated person's won't have, once
 * it arrives).
 */
export function ProfilePageSkeleton({personId}: {personId?: string}) {
  const me = useCurrentUser();
  const isOwn = personId !== undefined && me?.id === personId;
  return (
    <PageLayout
      title="Profile"
      header={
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
            <ButtonPlaceholder kind="button" icon={<EditIcon />} label="Edit profile" />
          ) : (
            <ButtonPlaceholder kind="button" icon={<ChatIcon />} label="Message" />
          )}
        </div>
      }
      aside={<PanelPlaceholder title="Reporting line" lines={['Their manager’s name']} />}
      asideLabel={null}>
      <div className={style({display: 'flex', flexDirection: 'column', gap: 16})}>
        <p className={style({font: 'title-lg', margin: 0})}>
          <Placeholder>Contact and details</Placeholder>
        </p>
        <div className={details}>
          <DetailPlaceholder label="Email" value="firstname.lastname@company" />
          <DetailPlaceholder label="Joined" value="1 January 2027" />
        </div>
      </div>
    </PageLayout>
  );
}
