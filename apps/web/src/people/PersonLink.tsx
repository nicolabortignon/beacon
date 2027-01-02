import type {UserSummary} from '@beacon/core';
import {Link} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {personHref} from '../lib/links';
import {roleLine} from '../lib/people';
import {metaFont} from '../ui/meta' with {type: 'macro'};
import {PersonAvatar} from '../ui/PersonAvatar';

const personRow = style({display: 'flex', alignItems: 'center', gap: 12});

// Metadata: Geist Mono at a fixed 12px.
const mono = style({
  ...metaFont(),
  color: 'gray-700'
});

/**
 * A person on a profile (a manager, a direct report): their photo or initials, name and job,
 * linking to them. S2 gap: S2 has no person or user row, so this composes S2's `Link` with
 * Beacon's `PersonAvatar`.
 */
export function PersonLink({person}: {person: UserSummary}) {
  return (
    <div className={personRow}>
      <PersonAvatar name={person.displayName} id={person.id} photo={person.photo} />
      <div className={style({display: 'flex', flexDirection: 'column'})}>
        <Link href={personHref(person.id)} isStandalone isQuiet>
          {person.displayName}
        </Link>
        {roleLine(person) && <span className={mono}>{roleLine(person)}</span>}
      </div>
    </div>
  );
}
