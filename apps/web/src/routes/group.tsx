import type {Group} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Content,
  Heading,
  IllustratedMessage,
  LabeledValue,
  LinkButton,
  ProgressCircle,
  Tab,
  TabList,
  TabPanel,
  Tabs
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useQuery} from '@tanstack/react-query';
import {useNavigate, useParams, useSearch} from '@tanstack/react-router';
import {PageHeading} from '../app/PageHeading';
import {PageLayout} from '../app/PageLayout';
import {GroupHeader} from '../groups/GroupHeader';
import {MembersPanel} from '../groups/MembersPanel';
import {POSTING_LABELS, PRIVACY_DESCRIPTIONS, PRIVACY_LABELS} from '../groups/privacy';
import {errorMessage} from '../lib/errors';
import {formatDate} from '../lib/format';
import {PostComposer} from '../composer';
import {groupQuery, groupRefOf} from '../lib/groups';
import {problemOf} from '../lib/http';
import {Feed} from '../posts/Feed';
import {metadata} from '../posts/RelativeTime';

export type GroupTab = 'posts' | 'about' | 'members';

const page = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 24,
  width: 'full',
  maxWidth: 960,
  padding: {default: 16, md: 32},
  boxSizing: 'border-box'
});

const panel = style({display: 'flex', flexDirection: 'column', gap: 24, paddingTop: 24});

const feedColumn = style({display: 'flex', flexDirection: 'column', gap: 24, maxWidth: 720});

/** A group: its posts, what it's about and who's in it. */
export function GroupPage() {
  const {id} = useParams({from: '/shell/groups/$id'});
  const group = useQuery(groupQuery(id));

  if (group.isPending) {
    return (
      <PageLayout title="Group" heading="Loading group…">
        <ProgressCircle isIndeterminate aria-label="Loading group" />
      </PageLayout>
    );
  }
  if (group.isError) {
    // Secret groups answer 404 to everyone outside them, exactly as missing ones do.
    const notFound = problemOf(group.error)?.status === 404;
    return (
      <div className={style({display: 'flex', flexGrow: 1, justifyContent: 'center', padding: 32})}>
        <title>{`${notFound ? 'Group not found' : 'Group unavailable'} · Beacon`}</title>
        <IllustratedMessage>
          <PageHeading>
            {notFound ? 'This group isn’t available' : 'This group couldn’t be loaded'}
          </PageHeading>
          <Content>
            {notFound
              ? 'It may not exist, or it’s a secret group you’re not in.'
              : errorMessage(group.error)}
          </Content>
          <ButtonGroup>
            {notFound ? (
              <LinkButton href="/groups" variant="secondary">
                Go to Groups
              </LinkButton>
            ) : (
              <Button variant="secondary" onPress={() => void group.refetch()}>
                Try again
              </Button>
            )}
          </ButtonGroup>
        </IllustratedMessage>
      </div>
    );
  }
  return <GroupView group={group.data} />;
}

function GroupView({group}: {group: Group}) {
  const {tab = 'posts'} = useSearch({from: '/shell/groups/$id'});
  const navigate = useNavigate({from: '/groups/$id'});
  return (
    <div className={page}>
      <title>{`${group.name} · Beacon`}</title>
      <GroupHeader group={group} />
      <Tabs
        aria-label={`${group.name} sections`}
        selectedKey={tab}
        onSelectionChange={key =>
          void navigate({
            search: previous => ({
              ...previous,
              tab: key === 'about' || key === 'members' ? key : undefined
            }),
            replace: true
          })
        }>
        <TabList>
          <Tab id="posts">Posts</Tab>
          <Tab id="about">About</Tab>
          <Tab id="members">Members</Tab>
        </TabList>
        <TabPanel id="posts">
          <div className={`${panel} ${feedColumn}`}>
            <GroupPosts group={group} />
          </div>
        </TabPanel>
        <TabPanel id="about">
          <div className={panel}>
            <About group={group} />
          </div>
        </TabPanel>
        <TabPanel id="members">
          <div className={panel}>
            <MembersPanel group={group} />
          </div>
        </TabPanel>
      </Tabs>
    </div>
  );
}

function GroupPosts({group}: {group: Group}) {
  return (
    <>
      {group.viewer.canPost && <PostComposer groups={[groupRefOf(group)]} />}
      <GroupFeed group={group} />
    </>
  );
}

function GroupFeed({group}: {group: Group}) {
  return (
    <Feed
      // Joining or leaving changes what the reader may see: start the feed afresh.
      key={`${group.id}:${group.viewerRole ?? 'outside'}`}
      source={{kind: 'group', groupId: group.id}}
      label={`Posts in ${group.name}`}
      showGroup={false}
      renderError={error =>
        problemOf(error)?.status === 404 ? (
          <IllustratedMessage>
            <Heading>{`Posts in ${group.name} aren’t available`}</Heading>
            <Content>The group may have been made secret or deleted.</Content>
          </IllustratedMessage>
        ) : problemOf(error)?.status === 403 ? (
          <IllustratedMessage>
            <Heading>{`Only members can see posts in ${group.name}`}</Heading>
            <Content>
              {group.viewer.canJoin
                ? 'Join the group to see its posts.'
                : group.viewer.pendingRequest
                  ? 'Your request to join is waiting for an admin or moderator.'
                  : group.viewer.canRequest
                    ? 'Ask to join, and you’ll see its posts once an admin or moderator approves.'
                    : 'An admin or moderator can add you.'}
            </Content>
          </IllustratedMessage>
        ) : undefined
      }
      emptyState={
        <IllustratedMessage>
          <Heading>No posts yet</Heading>
          <Content>
            {group.viewer.canPost
              ? 'Start the conversation: write the first post.'
              : 'Posts in this group will appear here.'}
          </Content>
        </IllustratedMessage>
      }
    />
  );
}

function About({group}: {group: Group}) {
  return (
    <>
      <section className={style({display: 'flex', flexDirection: 'column', gap: 8})}>
        <h2 className={style({font: 'title-lg', color: 'heading', margin: 0})}>About</h2>
        <p
          dir="auto"
          className={style({font: 'body', color: 'body', margin: 0, whiteSpace: 'pre-wrap'})}>
          {group.description || 'No description yet.'}
        </p>
      </section>
      <div
        className={style({
          display: 'grid',
          gridTemplateColumns: {default: ['1fr'], sm: ['1fr', '1fr']},
          gap: 16
        })}>
        <LabeledValue
          label="Privacy"
          value={`${PRIVACY_LABELS[group.privacy]}. ${PRIVACY_DESCRIPTIONS[group.privacy]}`}
        />
        <LabeledValue label="Who can post" value={POSTING_LABELS[group.posting]} />
        <LabeledValue
          label="Created"
          value={<span className={metadata}>{formatDate(group.createdAt)}</span>}
        />
        {group.isCompany && (
          <LabeledValue
            label="Members"
            value="Everyone in the organisation is a member of this group."
          />
        )}
      </div>
    </>
  );
}
