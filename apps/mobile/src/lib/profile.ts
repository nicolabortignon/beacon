// How a person's profile reads on screen. Pure, so it can be unit-tested in Node.

import type { OrgRole, User, UserSummary } from '@beacon/core';
import { directoryHref } from './directory';
import { formatLocalTime } from './time';

/** "Engineer · Research", or null when neither is set. */
export function jobLine(person: Pick<UserSummary, 'jobTitle' | 'department'>): string | null {
  const parts = [person.jobTitle, person.department].filter(present);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** Shown for owners and admins; members carry no label. */
export function roleLabel(role: OrgRole): string | null {
  switch (role) {
    case 'owner':
      return 'Owner';
    case 'admin':
      return 'Admin';
    case 'member':
      return null;
  }
}

export interface ProfileFact {
  readonly key: 'email' | 'pronouns' | 'department' | 'location' | 'time';
  readonly label: string;
  readonly value: string;
}

export interface ProfileFactsOptions {
  /**
   * Lists the department too (it's otherwise in the job line), where the profile links it to the
   * directory, as a row big enough to tap.
   */
  readonly withDepartment?: boolean;
}

/** Contact details and facts that are set, in display order. */
export function profileFacts(
  user: Pick<User, 'email' | 'pronouns' | 'location' | 'timeZone'> & Partial<Pick<User, 'department'>>,
  now: number,
  { withDepartment = false }: ProfileFactsOptions = {},
): ProfileFact[] {
  const facts: ProfileFact[] = [{ key: 'email', label: 'Email', value: user.email }];
  if (present(user.pronouns)) facts.push({ key: 'pronouns', label: 'Pronouns', value: user.pronouns });
  if (withDepartment && present(user.department)) facts.push({ key: 'department', label: 'Department', value: user.department });
  if (present(user.location)) facts.push({ key: 'location', label: 'Location', value: user.location });
  if (present(user.timeZone)) {
    const localTime = formatLocalTime(user.timeZone, now);
    facts.push(
      localTime !== null
        ? { key: 'time', label: 'Local time', value: `${localTime} · ${user.timeZone}` }
        : { key: 'time', label: 'Time zone', value: user.timeZone },
    );
  }
  return facts;
}

/**
 * Where a department or a location leads (Canopus): the directory filtered by it, with the hint that
 * says so. Null for the other facts.
 */
export function factDirectoryLink(fact: ProfileFact): { readonly href: ReturnType<typeof directoryHref>; readonly hint: string } | null {
  if (fact.key !== 'department' && fact.key !== 'location') return null;
  return { href: directoryHref({ [fact.key]: fact.value }), hint: `Shows everyone in ${fact.value} in the directory` };
}

/** Set and not blank. Also guards against fields a server left out. */
function present(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.trim() !== '';
}
