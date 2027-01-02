import {
  REACTION_EMOJI,
  REACTION_TYPES,
  type ReactionSummary,
  type ReactionType,
  type ReactorsPage,
  type UserSummary
} from '@beacon/core';
import {
  Content,
  Dialog,
  DialogTrigger,
  Heading,
  Tab,
  TabList,
  TabPanel,
  Tabs
} from '@react-spectrum/s2';
import {css, focusRing, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {QueryKey} from '@tanstack/react-query';
import {Button} from 'react-aria-components';
import {engagementApi, type ReactionTarget} from '../../lib/engagementApi';
import {hitArea} from '../../ui/hitArea' with {type: 'macro'};
import {metaFont} from '../../ui/meta' with {type: 'macro'};
import {PersonAvatarGroup} from '../../ui/PersonAvatarGroup';
import {PeopleList} from './PeopleList';
import {describeReactions, REACTION_LABELS, topReactions} from './reactions';
import {emojiText, metadataText} from './styles';

const summaryButton = style({
  ...focusRing(),
  // The box the hit area is centred on.
  position: 'relative',
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  paddingX: 4,
  paddingY: 2,
  borderStyle: 'none',
  borderRadius: 'full',
  backgroundColor: {default: 'transparent', isHovered: 'gray-100'},
  // The faces' rings are drawn in the colour of what they sit on (S2's `--s2-container-bg`): the
  // card's, or this fill while hovered.
  '--s2-container-bg': {type: 'backgroundColor', value: {isHovered: 'gray-100'}},
  cursor: 'default'
});

// The pill is 20px high (24px with faces, its 2px padding round their 20px group: the summary
// row's height, so nothing moves), and what can be pressed is at least 24px square (ui/hitArea.ts). On touch
// screens it's 44px under a post, where nothing else to press is within 12px of the pill (Like is
// 14px below). Under a comment (size S) the pill comes 4px after Reply or the reaction picker, so
// there it's 40px: a pill is at least 33px wide, so the area stays clear of them.
const pillTarget = {
  M: css(hitArea(24, 44)),
  S: css(hitArea(24, 40))
};

const count = style({
  ...metaFont(),
  color: {default: 'gray-700', forcedColors: 'ButtonText'}
});

const tabLabel = style({display: 'inline-flex', alignItems: 'center', gap: 4});

const panel = style({paddingTop: 16});

export interface ReactionSummaryButtonProps {
  target: ReactionTarget;
  summary: ReactionSummary;
  size?: 'S' | 'M';
  /**
   * The last people to react, newest first (a post's `postFaces(post).reactors`), shown between
   * the emoji and the count. Comments have none.
   */
  people?: readonly UserSummary[];
}

/**
 * The three most used reactions, the faces of the last people to react (a post's), and how many
 * reactions there are in all, which opens "Who reacted". Nothing until someone reacts. The faces
 * are decorative and have no "+N": the count beside them says how many, and its name stays the
 * counts' ("14 reactions: Like, Love and Celebrate"), as the list it opens names everyone.
 */
export function ReactionSummaryButton({
  target,
  summary,
  size = 'M',
  people = []
}: ReactionSummaryButtonProps) {
  if (summary.total === 0) return null;
  return (
    <DialogTrigger>
      <Button
        aria-label={describeReactions(summary)}
        className={renderProps => `${summaryButton(renderProps)} ${pillTarget[size]}`}>
        <span aria-hidden="true" className={emojiText({size})}>
          {topReactions(summary).map(type => REACTION_EMOJI[type])}
        </span>
        {people.length > 0 && (
          <PersonAvatarGroup
            people={people.map(person => ({
              id: person.id,
              name: person.displayName,
              photo: person.photo
            }))}
          />
        )}
        <span aria-hidden="true" className={count}>
          {summary.total.toLocaleString('en-GB')}
        </span>
      </Button>
      <WhoReactedDialog summary={summary} reactors={reactorsOf(target)} />
    </DialogTrigger>
  );
}

/** Where "Who reacted" gets its people: a query key, and a page of reactors for a key. */
export interface ReactorsSource {
  /** The key the lists share; each adds its reaction (or "all"). */
  queryKey: QueryKey;
  /** One page of who reacted, newest first, with `type` only (null: everyone). */
  fetchPage: (
    type: ReactionType | null,
    cursor: string | null,
    signal: AbortSignal
  ) => Promise<ReactorsPage>;
}

/** A post's or a comment's reactors. */
function reactorsOf(target: ReactionTarget): ReactorsSource {
  return {
    queryKey: ['reactors', target.kind, target.id],
    fetchPage: (type, cursor, signal) => engagementApi.reactors(target, {type, cursor}, signal)
  };
}

/**
 * Everyone who reacted, newest first, with a tab for each reaction that has been used: posts',
 * comments' and (through a `DialogContainer`) chat messages'.
 */
export function WhoReactedDialog({
  summary,
  reactors
}: {
  summary: ReactionSummary;
  reactors: ReactorsSource;
}) {
  const used = REACTION_TYPES.filter(type => summary.counts[type] > 0);
  return (
    <Dialog isDismissible size="M">
      <Heading slot="title">Who reacted</Heading>
      <Content>
        <Tabs aria-label="Reactions" density="compact">
          <TabList>
            <Tab id="all" aria-label={`All, ${summary.total}`}>
              <span className={tabLabel}>
                All <span className={metadataText}>{summary.total.toLocaleString('en-GB')}</span>
              </span>
            </Tab>
            {used.map(type => (
              <Tab key={type} id={type} aria-label={`${REACTION_LABELS[type]}, ${summary.counts[type]}`}>
                <span className={tabLabel}>
                  <span className={emojiText({size: 'M'})}>{REACTION_EMOJI[type]}</span>
                  <span className={metadataText}>
                    {summary.counts[type].toLocaleString('en-GB')}
                  </span>
                </span>
              </Tab>
            ))}
          </TabList>
          <TabPanel id="all">
            <div className={panel}>
              <ReactorList reactors={reactors} type={null} />
            </div>
          </TabPanel>
          {used.map(type => (
            <TabPanel key={type} id={type}>
              <div className={panel}>
                <ReactorList reactors={reactors} type={type} />
              </div>
            </TabPanel>
          ))}
        </Tabs>
      </Content>
    </Dialog>
  );
}

function ReactorList({reactors, type}: {reactors: ReactorsSource; type: ReactionType | null}) {
  return (
    <PeopleList
      label={type ? `People who reacted with ${REACTION_LABELS[type]}` : 'People who reacted'}
      queryKey={[...reactors.queryKey, type ?? 'all']}
      fetchPage={(cursor, signal) => reactors.fetchPage(type, cursor, signal)}
      person={reactor => reactor.user}
      detail={
        type
          ? undefined
          : reactor => (
              <span role="img" aria-label={REACTION_LABELS[reactor.type]} className={emojiText({size: 'M'})}>
                {REACTION_EMOJI[reactor.type]}
              </span>
            )
      }
      empty="Nobody has reacted yet."
    />
  );
}
