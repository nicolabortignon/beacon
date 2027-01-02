import type {UserProfile} from '@beacon/core';
import {
  Badge,
  Button,
  ButtonGroup,
  Content,
  IllustratedMessage,
  LabeledValue,
  Link,
  LinkButton,
  Text
} from '@react-spectrum/s2';
import EditIcon from '@react-spectrum/s2/icons/Edit';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useQuery} from '@tanstack/react-query';
import {useNavigate, useParams} from '@tanstack/react-router';
import {DocumentTitle} from '../app/DocumentTitle';
import {PageHeading} from '../app/PageHeading';
import {PageLayout, PageSection} from '../app/PageLayout';
import {MessageButton} from '../chat/MessageButton';
import {errorMessage} from '../lib/errors';
import {formatDate, formatLocalTime} from '../lib/format';
import {problemOf} from '../lib/http';
import {directoryHref} from '../lib/links';
import {profileQuery, roleLine} from '../lib/people';
import {isAdminRole, useCurrentUser} from '../lib/session';
import {PersonLink} from '../people/PersonLink';
import {RemovePersonPhoto} from '../people/RemovePersonPhoto';
import {ReportingLine} from '../people/ReportingLine';
import {autoColumns, measure} from '../ui/layout' with {type: 'macro'};
import {metaFont} from '../ui/meta' with {type: 'macro'};
import {ProfilePageSkeleton} from '../ui/PageSkeletons';
import {PersonAvatar} from '../ui/PersonAvatar';

const ROLE_LABELS = {owner: 'Owner', admin: 'Admin'} as const;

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
  ...metaFont(),
  color: 'gray-700'
});

const bio = style({font: 'body', color: 'body', margin: 0, whiteSpace: 'pre-wrap', ...measure()});

// Two across in the main column (608 to 640px), one on a phone.
const details = style({...autoColumns(240), gap: 16});

const subheading = style({font: 'title', color: 'heading', margin: 0});

// One after another; from 1280px, where the reporting line is a column of its own, as many across
// as fit: three at 1920px.
const peopleList = style({
  ...autoColumns(280),
  display: {default: 'flex', xl: 'grid'},
  flexDirection: 'column',
  listStyleType: 'none',
  margin: 0,
  padding: 0,
  gap: 12
});

const muted = style({font: 'body', color: 'gray-700', margin: 0});

/** A person's profile: who they are, how to reach them and where they sit in the organisation. */
export function PersonPage() {
  const {id} = useParams({from: '/shell/people/$id'});
  const profile = useQuery(profileQuery(id));

  if (profile.isPending) return <ProfilePageSkeleton personId={id} />;
  if (profile.isError) {
    const notFound = problemOf(profile.error)?.status === 404;
    return (
      <div className={style({display: 'flex', flexGrow: 1, justifyContent: 'center', padding: 32})}>
        <DocumentTitle page={notFound ? 'Person not found' : 'Profile unavailable'} />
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

/**
 * A profile: the person's header across the page, then who they are and how to reach them, with
 * their reporting line beside that from 1280px, and after it below (it's shown nowhere else).
 */
function Profile({person}: {person: UserProfile}) {
  const me = useCurrentUser();
  const isMe = me?.id === person.id;
  // Owners and admins remove someone else's photo here; their own goes from Edit profile.
  const canRemovePhoto = !isMe && isAdminRole(me?.orgRole) && person.photo !== null;
  const localTime = person.timeZone ? formatLocalTime(person.timeZone) : null;
  const role = person.orgRole === 'member' ? null : ROLE_LABELS[person.orgRole];
  return (
    <PageLayout
      title={person.displayName}
      header={
        <div className={profileHeader}>
          <PersonAvatar name={person.displayName} id={person.id} photo={person.photo} size="L" />
          <div className={style({flexGrow: 1, minWidth: 0})}>
            <PageHeading styles={heading}>{person.displayName}</PageHeading>
            {roleLine(person) && <RoleLine person={person} />}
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
            // Saved posts are in the account menu, with the reader's other own pages.
            <LinkButton href="/settings/profile" variant="secondary">
              <EditIcon />
              <Text>Edit profile</Text>
            </LinkButton>
          )}
          {!isMe && (person.status === 'active' || canRemovePhoto) && (
            <div className={style({display: 'flex', flexWrap: 'wrap', gap: 8})}>
              {person.status === 'active' && <MessageButton person={person} />}
              {canRemovePhoto && <RemovePersonPhoto person={person} />}
            </div>
          )}
        </div>
      }
      aside={<ReportingLinePanel person={person} />}
      asideLabel="Reporting line"
      narrowAside="stack">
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
          {person.location && (
            <LabeledValue
              label="Location"
              value={
                <Link href={directoryHref({location: person.location})}>{person.location}</Link>
              }
            />
          )}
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
    </PageLayout>
  );
}

/**
 * "Software Engineer · Engineering" under the person's name, the department a link to the
 * directory filtered by it (Canopus). Secondary, so the header stays calm: a neutral, underlined
 * link in the line's own font.
 */
function RoleLine({person: {jobTitle, department}}: {person: UserProfile}) {
  return (
    <p className={subtitle}>
      {jobTitle}
      {jobTitle && department && ' · '}
      {department && (
        <Link variant="secondary" href={directoryHref({department})}>
          {department}
        </Link>
      )}
    </p>
  );
}

/** Where the person sits in the organisation: their chain, manager and direct reports. */
function ReportingLinePanel({person}: {person: UserProfile}) {
  return (
    <PageSection heading="Reporting line">
      <ReportingLine person={person} />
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
