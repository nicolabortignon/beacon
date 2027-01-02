import type {Group} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Content,
  Heading,
  IllustratedMessage,
  LabeledValue,
  LinkButton,
  Tab,
  TabList,
  TabPanel,
  Tabs
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useQuery} from '@tanstack/react-query';
import {useNavigate, useParams, useSearch} from '@tanstack/react-router';
import {useEffect, useRef} from 'react';
import {DocumentTitle} from '../app/DocumentTitle';
import {PageHeading} from '../app/PageHeading';
import {PageColumns, PageLayout} from '../app/PageLayout';
import {GroupAside} from '../groups/GroupAside';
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
import {autoColumns, measure} from '../ui/layout' with {type: 'macro'};
import {GroupPageSkeleton} from '../ui/PageSkeletons';

export type GroupTab = 'posts' | 'about' | 'members';

const panel = style({display: 'flex', flexDirection: 'column', gap: 24, paddingTop: 24});

/** A group: its posts, what it's about and who's in it. */
export function GroupPage() {
  const {id} = useParams({from: '/shell/groups/$id'});
  const group = useQuery(groupQuery(id));

  if (group.isPending) return <GroupPageSkeleton />;
  if (group.isError) {
    // Secret groups answer 404 to everyone outside them, exactly as missing ones do.
    const notFound = problemOf(group.error)?.status === 404;
    return (
      <div className={style({display: 'flex', flexGrow: 1, justifyContent: 'center', padding: 32})}>
        <DocumentTitle page={notFound ? 'Group not found' : 'Group unavailable'} />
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

/**
 * The group's header across the page, then its tabs. The Posts tab holds the feed in a reading
 * column under the tabs' start, with what the group is about above who's in it in a narrower
 * column at the header's end from 1280px (`GroupAside`, a second place for the About and Members
 * tabs, so not rendered below that). About and Members take the page's whole width.
 */
function GroupView({group}: {group: Group}) {
  const {tab = 'posts'} = useSearch({from: '/shell/groups/$id'});
  const navigate = useNavigate({from: '/groups/$id'});
  const tabs = useRef<HTMLDivElement>(null);
  const shownTab = useRef(tab);
  useEffect(() => {
    if (shownTab.current === tab) return;
    shownTab.current = tab;
    // A link in the Posts tab's side column goes with it (the panel leaves once its exit has
    // played): focus goes to the tab now showing, rather than back to the start of the page.
    const active = document.activeElement;
    const isLeaving =
      !active ||
      active === document.body ||
      !active.isConnected ||
      (tabs.current?.contains(active) && active.closest('[data-exiting]'));
    if (!isLeaving) return;
    tabs.current
      ?.querySelector<HTMLElement>('[role="tablist"] [role="tab"][aria-selected="true"]')
      ?.focus();
  }, [tab]);
  return (
    <PageLayout title={group.name} header={<GroupHeader group={group} />}>
      <div ref={tabs} className={style({display: 'contents'})}>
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
            <div className={panel}>
              <PageColumns
                aside={<GroupAside group={group} />}
                asideLabel={`About ${group.name}`}
                narrowAside="hide">
                <GroupPosts group={group} />
              </PageColumns>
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
    </PageLayout>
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
            <Heading>{`You need to be a member to see posts in ${group.name}`}</Heading>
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
          className={style({
            font: 'body',
            color: 'body',
            margin: 0,
            whiteSpace: 'pre-wrap',
            ...measure()
          })}>
          {group.description || 'No description yet.'}
        </p>
      </section>
      {/* As many columns of facts as fit: two at 1024px, six at 1920px. */}
      <div className={style({...autoColumns(240), gap: 16})}>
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
