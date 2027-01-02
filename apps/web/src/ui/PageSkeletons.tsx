/**
 * Page skeletons: a page's header and body in the shapes they will have, while its data loads
 * (playbook §4.2), in place of a centred spinner. The router shows them for the group, post and
 * profile pages while it waits (router.tsx), and the pages themselves while their query is
 * pending.
 *
 * - S2 gap: S2 1.9.0 has `Skeleton`, which turns `Text` into shimmering, inert line boxes (as
 *   `FeedSkeleton` in posts/Feed.tsx uses it), but no page skeleton, and its `Heading`, `Tabs`,
 *   `Button` and `LabeledValue` don't render as placeholders. So headings, tabs and details are
 *   `Text` placeholders in boxes the size of the real ones.
 * - Composes: S2 `Skeleton` and `Text`; React Aria `VisuallyHidden`; Beacon's `PageHeading`,
 *   `PageLayout` and `Initials` (grey, without a name, where the person's circle will be).
 * - Tokens: the real pages' own: page padding 16/32 and gaps, `heading-xl`, `title`, `title-lg`,
 *   `ui`, `body`, Beacon's metadata size (Geist Mono 12/16), tabs 48px high, and the post card's
 *   16px padding, `lg` radius and `gray-200` border.
 * - Behaviour: each page has one `role="status"` line, which is its level-1 heading's text
 *   ("Loading group…"): the heading keeps a name when it has focus, and screen readers hear the
 *   wait once. Every placeholder is hidden from them and inert. Sizes follow the real layout, so
 *   the header and tabs don't move when the content arrives (on a phone, action buttons that wrap
 *   below a long group name still can).
 * - Exit: an S2 page or heading skeleton.
 */
import {Skeleton, Text} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {VisuallyHidden} from 'react-aria-components';
import {Initials} from '../app/Initials';
import {PageHeading} from '../app/PageHeading';
import {PageLayout} from '../app/PageLayout';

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
const meta = style({
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  margin: 0
});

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

/** Posts on their way, shaped like `PostCard`: author, time, a few lines and the actions. */
export function PostPlaceholders({count = 1}: {count?: number}) {
  return (
    <div aria-hidden="true" className={style({display: 'flex', flexDirection: 'column', gap: 16})}>
      {Array.from({length: count}, (_, index) => (
        <div key={index} className={postCard}>
          <div className={style({display: 'flex', alignItems: 'start', gap: 12})}>
            <Initials name="" />
            <div className={style({display: 'flex', flexDirection: 'column', gap: 4})}>
              <p className={style({font: 'ui', margin: 0})}>
                <Placeholder>Author name in Group name</Placeholder>
              </p>
              <p className={meta}>
                <Placeholder>3 hours ago</Placeholder>
              </p>
            </div>
          </div>
          <p className={style({font: 'body', margin: 0})}>
            <Placeholder>
              A few lines of a post that is on its way. A few more words of the post that is on its
              way.
            </Placeholder>
          </p>
          <p className={style({font: 'ui', margin: 0})}>
            <Placeholder>Like · Comment</Placeholder>
          </p>
        </div>
      ))}
    </div>
  );
}

/** The group page (routes/group.tsx) while it loads: name, facts, tabs and its first posts. */
export function GroupPageSkeleton() {
  return (
    <div className={page({})}>
      <title>Group · Beacon</title>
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
      <PostPlaceholders />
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
 * A person's profile (routes/person.tsx) while it loads: their circle, name and role, then the
 * start of their contact details.
 */
export function ProfilePageSkeleton() {
  return (
    <div className={page({isProfile: true})}>
      <title>Profile · Beacon</title>
      <div className={style({display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 24})}>
        <Initials name="" size="L" />
        <div className={style({flexGrow: 1, minWidth: 0})}>
          <PageHeading styles={heading}>
            <LoadingHeadingText status="Loading profile…" placeholder="Their full name" />
          </PageHeading>
          <p className={style({font: 'title', margin: 0, marginTop: 4})}>
            <Placeholder>Job title, Department</Placeholder>
          </p>
        </div>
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
