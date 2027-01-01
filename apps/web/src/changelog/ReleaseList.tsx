import {highlights, type Release} from '@beacon/core';
import {Badge, Disclosure, DisclosurePanel, DisclosureTitle} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMemo} from 'react';
import {BeaconMarkdown} from '../posts/BeaconMarkdown';
import {changelogBlocks, formatReleaseDate} from './format';

const releaseList = style({display: 'flex', flexDirection: 'column', gap: 40});

const releaseEntry = style({display: 'flex', flexDirection: 'column', gap: 12});

const versionHeading = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  columnGap: 12,
  rowGap: 4,
  margin: 0,
  font: 'title-lg',
  color: 'heading'
});

// Metadata: Geist Mono at a fixed 12px.
const releaseDate = style({
  margin: 0,
  marginTop: 4,
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: 'gray-700'
});

const build = style({
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  fontWeight: 'normal',
  color: 'gray-700'
});

const list = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  margin: 0,
  paddingStart: 24,
  font: 'body',
  color: 'body'
});

const sections = style({display: 'flex', flexDirection: 'column', gap: 16});

const sectionHeading = style({margin: 0, marginBottom: 8, font: 'title-sm', color: 'heading'});

/**
 * Releases, as given (newest first): each with its version and date, its highlights, and all its
 * changes in a disclosure. `currentVersion`, the running app's, gets a "Your version" badge and,
 * when `currentCommit` is known, the build's short commit: builds of one version differ on staging.
 *
 * Headings: each release is a level 2 under the page's heading, its disclosure a level 3 and the
 * disclosure's sections ("Added", "Fixed"...) level 4.
 */
export function ReleaseList({
  releases,
  currentVersion,
  currentCommit
}: {
  releases: readonly Release[];
  currentVersion: string;
  /** The running build's commit, as /api/health reports it. */
  currentCommit?: string;
}) {
  return (
    <div className={releaseList}>
      {releases.map(release => (
        <ReleaseNotes
          key={release.version}
          release={release}
          isCurrent={release.version === currentVersion}
          commit={currentCommit}
        />
      ))}
    </div>
  );
}

function ReleaseNotes({
  release,
  isCurrent,
  commit
}: {
  release: Release;
  isCurrent: boolean;
  commit?: string;
}) {
  const headingId = `release-${release.version}`;
  const shortCommit = commit?.trim().slice(0, 7);
  const summary = highlights(release);
  return (
    <article aria-labelledby={headingId} className={releaseEntry}>
      <div>
        <h2 id={headingId} className={versionHeading}>
          {`Beacon ${release.version}`}
          {isCurrent && (
            <>
              {' '}
              <Badge variant="neutral" fillStyle="subtle" size="M">
                Your version
              </Badge>
              {shortCommit && (
                <>
                  {' '}
                  <span className={build}>{`build ${shortCommit}`}</span>
                </>
              )}
            </>
          )}
        </h2>
        <p className={releaseDate}>
          Released <time dateTime={release.date}>{formatReleaseDate(release.date)}</time>
        </p>
      </div>
      {summary.length > 0 && <EntryList entries={summary} />}
      {release.sections.length > 0 && (
        <Disclosure isQuiet>
          <DisclosureTitle level={3}>{`All changes in ${release.version}`}</DisclosureTitle>
          <DisclosurePanel>
            <div className={sections}>
              {release.sections.map((section, index) => (
                <div key={index}>
                  {section.title && <h4 className={sectionHeading}>{section.title}</h4>}
                  <EntryList entries={section.items} />
                </div>
              ))}
            </div>
          </DisclosurePanel>
        </Disclosure>
      )}
    </article>
  );
}

function EntryList({entries}: {entries: readonly string[]}) {
  return (
    <ul className={list}>
      {entries.map((entry, index) => (
        <li key={index}>
          <Entry text={entry} />
        </li>
      ))}
    </ul>
  );
}

/** One line of the changelog, through the Beacon Markdown renderer posts use. */
function Entry({text}: {text: string}) {
  const blocks = useMemo(() => changelogBlocks(text), [text]);
  return <BeaconMarkdown blocks={blocks} />;
}
