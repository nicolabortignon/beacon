import type {Group, GroupRef} from '@beacon/core';
import {
  Button,
  Content,
  Heading,
  InlineAlert,
  LabeledValue,
  Link,
  LinkButton,
  ProgressCircle,
  Skeleton,
  Text
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useInfiniteQuery, useQuery} from '@tanstack/react-query';
import type {ReactNode} from 'react';
import {PageSection} from '../app/PageLayout';
import {errorMessage} from '../lib/errors';
import {groupQuery, membersQuery} from '../lib/groups';
import {groupHref} from '../lib/links';
import {measure} from '../ui/layout' with {type: 'macro'};
import {PersonAvatarGroup} from '../ui/PersonAvatarGroup';
import {POSTING_LABELS, PRIVACY_LABELS} from './privacy';

/*
 * A group's side column (Hadar, docs/plans/2027-01-02-hadar-full-width.md): what it's about and
 * who's in it, beside its posts from 1280px, and beside one of its posts on the post's page. A
 * second place, never the only one: the group's About and Members tabs hold all of it, so pages
 * render it only from 1280px (`narrowAside="hide"`), and its requests run only then.
 *
 * A composition of S2 components (`LabeledValue`, `Link`, `LinkButton`, `InlineAlert`, `Skeleton`)
 * in `PageSection`s, each a panel with a level-2 heading, and Beacon's `PersonAvatarGroup` for the
 * first members' faces until Canopus's photos; no look of its own.
 */

// At the readable measure, and clipped to about six lines: the About tab has the rest.
const description = style({
  font: 'body',
  color: 'body',
  margin: 0,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
  lineClamp: 6,
  ...measure()
});

const facts = style({display: 'flex', flexDirection: 'column', gap: 16});

const faces = style({display: 'flex', alignItems: 'start', gap: 8, minHeight: 20});

/** The group's description, then privacy and who can post, with `link` between them. */
function AboutBody({group, link}: {group: Group; link?: ReactNode}) {
  return (
    <>
      <p dir="auto" className={description}>
        {group.description || 'No description yet.'}
      </p>
      {link}
      <div className={facts}>
        <LabeledValue label="Privacy" value={PRIVACY_LABELS[group.privacy]} />
        <LabeledValue label="Who can post" value={POSTING_LABELS[group.posting]} />
      </div>
    </>
  );
}

/** "See all 8 members", or for a group of one "See the 1 member". */
function seeAllMembers(count: number): string {
  return count === 1 ? 'See the 1 member' : `See all ${count} members`;
}

/** How many faces the Members panel shows before counting the rest. */
const FACES = 5;

/** The first members' faces, from the Members tab's own first page, and a way to them all. */
function MembersPanel({group}: {group: Group}) {
  const members = useInfiniteQuery(membersQuery(group.id, ''));
  const people = (members.data?.pages[0]?.items ?? []).map(({user}) => ({
    id: user.id,
    name: user.displayName,
    photo: user.photo ?? null
  }));
  return (
    <PageSection heading="Members">
      {members.isError ? (
        <InlineAlert variant="negative">
          <Heading>Members couldn’t be loaded</Heading>
          <Content>
            {errorMessage(members.error)}{' '}
            <Button
              variant="secondary"
              isPending={members.isFetching}
              onPress={() => void members.refetch()}>
              Try again
            </Button>
          </Content>
        </InlineAlert>
      ) : (
        <div className={faces}>
          {members.isPending ? (
            <ProgressCircle size="S" isIndeterminate aria-label="Loading members" />
          ) : (
            <PersonAvatarGroup
              people={people}
              max={FACES}
              total={group.memberCount}
              countPlacement="after"
            />
          )}
        </div>
      )}
      <Link href={`${groupHref(group.id)}?tab=members`} isStandalone>
        {seeAllMembers(group.memberCount)}
      </Link>
    </PageSection>
  );
}

/**
 * Beside a group's posts: what it's about (the description, clipped, and a way to its About tab;
 * privacy and who can post), then who's in it (the first members' faces and a way to its Members
 * tab).
 */
export function GroupAside({group}: {group: Group}) {
  return (
    <>
      <PageSection heading="About">
        <AboutBody
          group={group}
          link={
            <Link href={`${groupHref(group.id)}?tab=about`} isStandalone>
              More about this group
            </Link>
          }
        />
      </PageSection>
      <MembersPanel group={group} />
    </>
  );
}

/**
 * Beside one of a group's posts: what the group is about, loaded here (it's usually cached from
 * the group's page), and a way to it, which from 1280px takes the place of "More from" under the
 * post. The post says the group's name, so the heading and the way to it don't wait.
 */
export function PostGroupAside({group: ref}: {group: GroupRef}) {
  const group = useQuery(groupQuery(ref.id));
  return (
    <PageSection heading={ref.name}>
      {group.isPending ? (
        <p aria-hidden="true" className={description}>
          <Skeleton isLoading>
            <Text>What the group is for, in a sentence or two of its description.</Text>
          </Skeleton>
        </p>
      ) : group.isError ? (
        <InlineAlert variant="negative">
          <Heading>{`About ${ref.name} couldn’t be loaded`}</Heading>
          <Content>
            {errorMessage(group.error)}{' '}
            <Button
              variant="secondary"
              isPending={group.isFetching}
              onPress={() => void group.refetch()}>
              Try again
            </Button>
          </Content>
        </InlineAlert>
      ) : (
        <AboutBody group={group.data} />
      )}
      <div>
        <LinkButton href={groupHref(ref.id)} variant="secondary">
          {`Go to ${ref.name}`}
        </LinkButton>
      </div>
    </PageSection>
  );
}
