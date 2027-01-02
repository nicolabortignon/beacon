import { Avatar } from './Avatar';
import { AvatarGroup } from './AvatarGroup';
import type { AvatarGroupPerson } from './avatarGroupModel';
import type { AvatarPhoto } from './avatarModel';
import { CONVERSATION_AVATAR_SIZE, GROUP_AVATAR_MAX, GROUP_AVATAR_SIZE, groupAvatar } from './conversationListItemModel';

export interface ConversationAvatarProps {
  /** The conversation's name: without anyone else listed, its initials, in grey. */
  name: string;
  /** A one-to-one's other person's account id, for their colour. Leave it out for a group. */
  avatarId?: string;
  /** A one-to-one's other person's photo, over their initials. Leave it out for a group. */
  avatarPhoto?: AvatarPhoto | null;
  /**
   * A group's members besides the reader, in the server's order (those there longest first; it
   * lists up to 5), with their photos: the first 3 show. Leave it out for a one-to-one.
   */
  members?: readonly AvatarGroupPerson[];
  /** A group's number of people, the reader included: "+N" counts the others from it. */
  memberCount?: number;
  /** A one-to-one's avatar diameter: 40 in the list, 32 in the thread's header. A group's are 20. */
  size?: number;
}

/**
 * Who a conversation is with, as the chat list's rows and the thread's header show it: a
 * one-to-one's other person (their photo over their initials), or a group's first three members
 * overlapping, with "+N" under them for the others, counted from `memberCount`. A group with no
 * one else listed shows its name's initials in grey. Hidden from screen readers: the name beside it
 * says who it's with, and a row's label says how many ("Design team, 20 people").
 */
export function ConversationAvatar({ name, avatarId, avatarPhoto, members, memberCount, size = CONVERSATION_AVATAR_SIZE }: ConversationAvatarProps) {
  const group = groupAvatar(members, memberCount);
  if (group === null) return <Avatar name={name} id={avatarId} photo={avatarPhoto} size={size} />;
  return <AvatarGroup people={group.people} total={group.total} size={GROUP_AVATAR_SIZE} max={GROUP_AVATAR_MAX} overflowPosition="below" decorative />;
}
