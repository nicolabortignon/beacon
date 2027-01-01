// The create and edit group form, without React: checks that mirror the server's limits (name
// 1–80 characters, description up to 1,000) and the request each mode sends. Pure, so it can be
// unit-tested in Node.

import { GROUP_LIMITS, type CreateGroupRequest, type Group, type GroupPosting, type GroupPrivacy, type GroupUpdate } from '@beacon/core';
import type { FieldErrors } from './validation';

export const GROUP_FIELDS = ['name', 'description', 'privacy', 'posting'] as const;
export type GroupField = (typeof GROUP_FIELDS)[number];

export interface GroupDraft {
  readonly name: string;
  readonly description: string;
  readonly privacy: GroupPrivacy;
  readonly posting: GroupPosting;
}

/** New groups start open, with every member able to post. */
export const NEW_GROUP_DRAFT: GroupDraft = { name: '', description: '', privacy: 'open', posting: 'members' };

export function groupDraft(group: Group): GroupDraft {
  return { name: group.name, description: group.description, privacy: group.privacy, posting: group.posting };
}

const characters = (value: string) => Array.from(value.trim()).length;
const limit = (count: number) => `Use ${count.toLocaleString('en-GB')} characters or fewer.`;

export function validateGroup(draft: GroupDraft): FieldErrors<GroupField> {
  const errors: FieldErrors<GroupField> = {};
  const name = characters(draft.name);
  if (name === 0) errors.name = 'Enter a name for the group.';
  else if (name > GROUP_LIMITS.nameMaxLength) errors.name = limit(GROUP_LIMITS.nameMaxLength);
  if (characters(draft.description) > GROUP_LIMITS.descriptionMaxLength) errors.description = limit(GROUP_LIMITS.descriptionMaxLength);
  return errors;
}

export function createGroupRequest(draft: GroupDraft): CreateGroupRequest {
  const description = draft.description.trim();
  return {
    name: draft.name.trim(),
    ...(description !== '' ? { description } : {}),
    privacy: draft.privacy,
    posting: draft.posting,
  };
}

/** Only the fields that changed, trimmed. */
export function groupChanges(group: Group, draft: GroupDraft): GroupUpdate {
  const changes: { -readonly [K in keyof GroupUpdate]: GroupUpdate[K] } = {};
  const name = draft.name.trim();
  const description = draft.description.trim();
  if (name !== group.name) changes.name = name;
  if (description !== group.description) changes.description = description;
  if (draft.privacy !== group.privacy) changes.privacy = draft.privacy;
  if (draft.posting !== group.posting) changes.posting = draft.posting;
  return changes;
}

const PRIVACY_RANK: Readonly<Record<GroupPrivacy, number>> = { open: 0, closed: 1, secret: 2 };

/** True when `next` is less private than `current`, which the server allows only while the group has no posts. */
export function widensPrivacy(current: GroupPrivacy, next: GroupPrivacy): boolean {
  return PRIVACY_RANK[next] < PRIVACY_RANK[current];
}

/**
 * A note, not a block, when the chosen privacy makes a group that has had posts less private. The
 * server counts only posts that haven't been deleted, so only it knows; its `privacy_widening`
 * answer explains a refusal.
 */
export function privacyNote(group: Pick<Group, 'privacy' | 'lastPostAt'> | undefined, next: GroupPrivacy): string | null {
  if (group === undefined || group.lastPostAt === null || !widensPrivacy(group.privacy, next)) return null;
  return 'Groups can become less private only while they have no posts. This one has had posts, so saving works only if they’ve all been deleted.';
}
