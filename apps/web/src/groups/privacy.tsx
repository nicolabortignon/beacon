import type {GroupPosting, GroupPrivacy} from '@beacon/core';
import GlobeGridIcon from '@react-spectrum/s2/icons/GlobeGrid';
import LockIcon from '@react-spectrum/s2/icons/Lock';
import VisibilityOffIcon from '@react-spectrum/s2/icons/VisibilityOff';
import type {ComponentProps} from 'react';

export const PRIVACY_LABELS: Record<GroupPrivacy, string> = {
  open: 'Open',
  closed: 'Closed',
  secret: 'Secret'
};

/**
 * What each privacy setting means, for the people choosing it. The organisation's owners and
 * admins read closed and secret groups without joining (Peacock), and the words say so.
 */
export const PRIVACY_DESCRIPTIONS: Record<GroupPrivacy, string> = {
  open: 'Anyone in the organisation can find the group, read its posts and join.',
  closed:
    'Anyone can find the group and see who’s in it. Only members and the organisation’s owners and admins read its posts.',
  secret:
    'Only members and the organisation’s owners and admins can find the group, see who’s in it and read its posts.'
};

export const POSTING_LABELS: Record<GroupPosting, string> = {
  members: 'All members',
  admins: 'Only admins and moderators'
};

const ICONS = {open: GlobeGridIcon, closed: LockIcon, secret: VisibilityOffIcon} as const;

/** The privacy setting's icon. Decorative: its label is always shown beside it. */
export function PrivacyIcon({
  privacy,
  ...props
}: {privacy: GroupPrivacy} & Omit<ComponentProps<typeof LockIcon>, 'aria-hidden'>) {
  const Icon = ICONS[privacy];
  return <Icon {...props} aria-hidden="true" />;
}

/**
 * Who can see a post in a group with this privacy, for the composer's "who can see this" line.
 * `orgName` is the organisation's name, when known.
 */
export function audienceOf(
  group: {name: string; privacy: GroupPrivacy},
  orgName: string | null | undefined
): string {
  if (group.privacy === 'open') {
    return orgName
      ? `Everyone at ${orgName} can see this post.`
      : 'Everyone in your organisation can see this post.';
  }
  return group.privacy === 'closed'
    ? `Only members of ${group.name} and your organisation’s owners and admins can see this post.`
    : `${group.name} is secret: only its members and your organisation’s owners and admins can see this post.`;
}
