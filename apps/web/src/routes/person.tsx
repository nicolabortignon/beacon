import type {UserProfile, UserSummary} from '@beacon/core';
import {
  Badge,
  Button,
  ButtonGroup,
  Content,
  IllustratedMessage,
  LabeledValue,
  Link,
  LinkButton,
  ProgressCircle,
  Text
} from '@react-spectrum/s2';
import BookmarkIcon from '@react-spectrum/s2/icons/Bookmark';
import EditIcon from '@react-spectrum/s2/icons/Edit';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useQuery} from '@tanstack/react-query';
import {useNavigate, useParams} from '@tanstack/react-router';
import {Initials} from '../app/Initials';
import {PageHeading} from '../app/PageHeading';
import {PageLayout, PageSection} from '../app/PageLayout';
import {errorMessage} from '../lib/errors';
import {formatDate, formatLocalTime} from '../lib/format';
import {problemOf} from '../lib/http';
import {personHref} from '../lib/links';
import {profileQuery, roleLine} from '../lib/people';
import {useCurrentUser} from '../lib/session';

const ROLE_LABELS = {owner: 'Owner', admin: 'Admin'} as const;

const page = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 32,
  width: 'full',
  maxWidth: 960,
  padding: {default: 16, md: 32},
  boxSizing: 'border-box'
});

const profileHeader = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 24
});

const heading = style({font: 'heading-xl', color: 'heading', margin: 0});

const subtitle = style({font: 'title', color: 'body', margin: 0, marginTop: 4});

const tags = style({display: 'flex', alignItems: 'center', gap: 8, marginTop: 8});

// Metadata: Geist Mono at a fixed 12px.
const mono = style({
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: 'gray-700'
});

const bio = style({font: 'body', color: 'body', margin: 0, whiteSpace: 'pre-wrap'});

const details = style({
  display: 'grid',
  gridTemplateColumns: {default: ['1fr'], sm: ['1fr', '1fr']},
  gap: 16
});

const subheading = style({font: 'title', color: 'heading', margin: 0});

const peopleList = style({
  listStyleType: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: 12
});

const personRow = style({display: 'flex', alignItems: 'center', gap: 12});

const muted = style({font: 'body', color: 'gray-700', margin: 0});

/** A person's profile: who they are, how to reach them and where they sit in the organisation. */
export function PersonPage() {
  const {id} = useParams({from: '/shell/people/$id'});
  const profile = useQuery(profileQuery(id));

  if (profile.isPending) {
    return (
      <PageLayout title="Profile" heading="Loading profile…">
        <ProgressCircle isIndeterminate aria-label="Loading profile" />
      </PageLayout>
    );
  }
  if (profile.isError) {
    const notFound = problemOf(profile.error)?.status === 404;
    return (
      <div className={style({display: 'flex', flexGrow: 1, justifyContent: 'center', padding: 32})}>
        <title>{`${notFound ? 'Person not found' : 'Profile unavailable'} · Beacon`}</title>
        <IllustratedMessage>
          <PageHeading>
            {notFound ? 'This person isn’t in the directory' : 'This profile couldn’t be loaded'}
          </PageHeading>
          <Content>
            {notFound
              ? 'They may have left the organisation, or the link is wrong.'
              : errorMessage(profile.error)}
          </Content>
          <ButtonGroup>
            {notFound ? (
              <LinkButton href="/people" variant="secondary">
                Go to People
              </LinkButton>
            ) : (
              <Button variant="secondary" onPress={() => void profile.refetch()}>
                Try again
              </Button>
            )}
          </ButtonGroup>
        </IllustratedMessage>
      </div>
    );
  }
  return <Profile person={profile.data} />;
}

function Profile({person}: {person: UserProfile}) {
  const isMe = useCurrentUser()?.id === person.id;
  const localTime = person.timeZone ? formatLocalTime(person.timeZone) : null;
  const role = person.orgRole === 'member' ? null : ROLE_LABELS[person.orgRole];
  return (
    <div className={page}>
      <title>{`${person.displayName} · Beacon`}</title>
      <div className={profileHeader}>
        <Initials name={person.displayName} id={person.id} size="L" />
        <div className={style({flexGrow: 1, minWidth: 0})}>
          <PageHeading styles={heading}>{person.displayName}</PageHeading>
          {roleLine(person) && <p className={subtitle}>{roleLine(person)}</p>}
          {(person.pronouns || role) && (
            <div className={tags}>
              {person.pronouns && <span className={mono}>{person.pronouns}</span>}
              {role && (
                <Badge variant="neutral" fillStyle="subtle" size="M">
                  {role}
                </Badge>
              )}
            </div>
          )}
        </div>
        {isMe && (
          <div className={style({display: 'flex', flexWrap: 'wrap', gap: 8})}>
            <LinkButton href="/settings/profile" variant="secondary">
              <EditIcon />
              <Text>Edit profile</Text>
            </LinkButton>
            {/* Only they see it: their saved posts are theirs alone. */}
            <LinkButton href="/saved" variant="secondary">
              <BookmarkIcon />
              <Text>Saved posts</Text>
            </LinkButton>
          </div>
        )}
      </div>

      {person.bio && (
        <PageSection heading="About">
          <p className={bio}>{person.bio}</p>
        </PageSection>
      )}

      <PageSection heading="Contact and details">
        <div className={details}>
          <LabeledValue
            label="Email"
            value={<Link href={`mailto:${person.email}`}>{person.email}</Link>}
          />
          {person.location && <LabeledValue label="Location" value={person.location} />}
          {localTime && (
            <LabeledValue
              label="Local time"
              value={<span className={mono}>{`${localTime} · ${person.timeZone}`}</span>}
            />
          )}
          <LabeledValue
            label="Joined"
            value={<span className={mono}>{formatDate(person.createdAt)}</span>}
          />
        </div>
      </PageSection>

      <PageSection heading="Reporting line">
        <div className={style({display: 'flex', flexDirection: 'column', gap: 8})}>
          <h3 className={subheading}>Manager</h3>
          {person.manager ? (
            <PersonLink person={person.manager} />
          ) : (
            <p className={muted}>No manager set.</p>
          )}
        </div>
        <div className={style({display: 'flex', flexDirection: 'column', gap: 8})}>
          <h3 className={subheading}>
            {person.reports.length > 0
              ? `Direct reports (${person.reports.length})`
              : 'Direct reports'}
          </h3>
          {person.reports.length > 0 ? (
            <ul className={peopleList}>
              {person.reports.map(report => (
                <li key={report.id}>
                  <PersonLink person={report} />
                </li>
              ))}
            </ul>
          ) : (
            <p className={muted}>No direct reports.</p>
          )}
        </div>
        {person.status === 'active' && <ShowInOrgChart id={person.id} />}
      </PageSection>
    </div>
  );
}

function PersonLink({person}: {person: UserSummary}) {
  return (
    <div className={personRow}>
      <Initials name={person.displayName} id={person.id} />
      <div className={style({display: 'flex', flexDirection: 'column'})}>
        <Link href={personHref(person.id)} isStandalone isQuiet>
          {person.displayName}
        </Link>
        {roleLine(person) && <span className={mono}>{roleLine(person)}</span>}
      </div>
    </div>
  );
}

/**
 * Opens the org chart at this person, with their chain opened. A button, because the app's link
 * type can't carry a query yet (the chart's address is `/people?tab=org-chart&focus=…`).
 */
function ShowInOrgChart({id}: {id: string}) {
  const navigate = useNavigate();
  return (
    <div>
      <Button
        variant="secondary"
        onPress={() => void navigate({to: '/people', search: {tab: 'org-chart', focus: id}})}>
        Show in org chart
      </Button>
    </div>
  );
}
