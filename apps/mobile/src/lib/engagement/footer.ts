// What a post card's engagement footer shows, from the post's counts and the server's viewer flags:
// the summary line (reactions, "N comments", "Seen by N") and the React and Comment buttons, and the
// faces beside the reactions and "Seen by" (Canopus slice 5). Pure, so it can be unit-tested in Node.

import { postFaces, type Post, type ReactionSummary, type UserSummary } from '@beacon/core';
import type { AvatarGroupPerson, AvatarGroupSize } from '@beacon/ui-native';
import type { PhotoSource } from '@/lib/media/urls';

export interface PostFooter {
  /** The line with the reaction summary, comment count and seen count. */
  readonly summary: boolean;
  /** "N comments": a link to the post, plain text on the post's own screen, or nothing. */
  readonly comments: 'link' | 'text' | null;
  /** "Seen by N": a link to the list for the author and the group's admins and moderators, text for everyone else. */
  readonly seenBy: 'link' | 'text' | null;
  readonly react: boolean;
  readonly comment: boolean;
  /** The last people to react, newest first, beside the reactions: at most three, none without reactions. */
  readonly reactionFaces: readonly UserSummary[];
  /** The last people to see the post, newest first, beside "Seen by" as a link; none as text. */
  readonly seenFaces: readonly UserSummary[];
}

/**
 * `reactions` is the summary shown, the reader's own change included, with the post's last reactors
 * (`recent`). A post kept from before faces (no `recent`, no `recentlySeenBy`) shows none.
 */
export function postFooter(
  post: Pick<Post, 'commentCount' | 'seenCount' | 'viewer'> & { readonly recentlySeenBy?: readonly UserSummary[] | null },
  reactions: ReactionSummary & { readonly recent?: readonly UserSummary[] | null },
  options: { readonly onPostScreen: boolean },
): PostFooter {
  const comments = post.commentCount > 0 ? (options.onPostScreen ? 'text' : 'link') : null;
  const seenBy = post.seenCount > 0 ? (post.viewer.canSeeSeenBy ? 'link' : 'text') : null;
  const faces = postFaces({ reactions, seenCount: post.seenCount, recentlySeenBy: post.recentlySeenBy, viewer: post.viewer });
  return {
    summary: reactions.total > 0 || comments !== null || seenBy !== null,
    comments,
    seenBy,
    react: post.viewer.canReact,
    comment: post.viewer.canComment,
    reactionFaces: faces.reactors,
    seenFaces: seenBy === 'link' ? faces.seenBy : [],
  };
}

/** The faces' diameter in points: the kit's `AvatarGroup` at S2's size 20, one initial in Geist Mono. */
export const FACE_SIZE = 20 satisfies AvatarGroupSize;

/**
 * The people of a stack of faces as the kit's `AvatarGroup` takes them: each photo's variant for
 * `FACE_SIZE` through `photoSource` (the app's `usePhotoSource`, so a `thumb`); initials without it.
 */
export function faceAvatars(people: readonly UserSummary[], photoSource?: PhotoSource): AvatarGroupPerson[] {
  return people.map((person) => ({ id: person.id, name: person.displayName, photo: photoSource?.(person.photo, FACE_SIZE) ?? null }));
}
