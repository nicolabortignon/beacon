import type {CaseStatus} from '@beacon/core';
import {
  ButtonGroup,
  Content,
  IllustratedMessage,
  LinkButton,
  Tab,
  TabList,
  TabPanel,
  Tabs
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useNavigate, useSearch} from '@tanstack/react-router';
import {DocumentTitle} from '../app/DocumentTitle';
import {PageHeading} from '../app/PageHeading';
import {PageLayout} from '../app/PageLayout';
import {plural} from '../lib/format';
import {problemOf} from '../lib/http';
import {useModerationCases} from '../lib/moderation';
import {useAnnounceResults} from '../lib/useAnnounceResults';
import {CaseTable} from '../moderation/CaseTable';

// The tabs, and the wide table in them, never widen the page: the table scrolls inside itself.
const tabs = style({width: 'full', minWidth: 0});

const panel = style({
  paddingTop: 16,
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
  minWidth: 0
});

/**
 * The moderation queue (Eltanin): reports gathered into cases, in Open and Resolved tabs (the tab
 * in the address, Open by default). Open cases come oldest first, so none waits for ever. People
 * who moderate nothing (the server refuses them the list) are told so.
 */
export function ModerationPage() {
  const {tab} = useSearch({from: '/shell/reports/moderation'});
  const status: CaseStatus = tab ?? 'open';
  const navigate = useNavigate({from: '/moderation'});
  const cases = useModerationCases(status);
  const count = cases.isSuccess
    ? cases.data.pages.reduce((sum, page) => sum + page.items.length, 0)
    : undefined;

  // Switching tabs changes the table under screen reader users: they hear what it holds now.
  useAnnounceResults({status}, count, cases.hasNextPage, {
    none: status === 'open' ? 'No open reports.' : 'No resolved reports yet.',
    some: n => plural(n, `${status} report`, `${status} reports`)
  });

  if (problemOf(cases.error)?.status === 403) return <NoReportsAccess />;
  return (
    <PageLayout
      title="Reports"
      description="Posts, comments and messages people reported to the moderators. The oldest open reports come first.">
      <Tabs
        aria-label="Reports"
        styles={tabs}
        selectedKey={status}
        onSelectionChange={key =>
          void navigate({search: {tab: key === 'resolved' ? 'resolved' : undefined}})
        }>
        <TabList>
          <Tab id="open">Open</Tab>
          <Tab id="resolved">Resolved</Tab>
        </TabList>
        <TabPanel id="open">
          <div className={panel}>
            <CaseTable status="open" cases={cases} />
          </div>
        </TabPanel>
        <TabPanel id="resolved">
          <div className={panel}>
            <CaseTable status="resolved" cases={cases} />
          </div>
        </TabPanel>
      </Tabs>
    </PageLayout>
  );
}

/** For anyone who moderates nothing: what Reports is, and who it's for. */
function NoReportsAccess() {
  return (
    <div className={style({display: 'flex', flexGrow: 1, justifyContent: 'center', padding: 32})}>
      <DocumentTitle page="Reports" />
      <IllustratedMessage>
        <PageHeading>You don’t have access to Reports</PageHeading>
        <Content>
          Reports go to your organisation’s owners and admins, and to the admins and moderators of
          the group they’re about.
        </Content>
        <ButtonGroup>
          <LinkButton href="/" variant="secondary">
            Go to Home
          </LinkButton>
        </ButtonGroup>
      </IllustratedMessage>
    </div>
  );
}
