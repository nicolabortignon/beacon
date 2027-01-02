/** The address of a person's profile. */
export type PersonHref = `/people/${string}`;
/** The address of a group's page. */
export type GroupHref = `/groups/${string}`;
/** The address of a single post. */
export type PostHref = `/posts/${string}`;
/** The address of a hashtag's feed. */
export type HashtagHref = `/hashtags/${string}`;
/** Links in posts to other sites, which open in a new tab. */
export type ExternalHref = `http://${string}` | `https://${string}`;
/** An attachment's bytes (`/api/v1/media/{id}/{variant}`): links to it download it. */
export type MediaHref = `/api/v1/media/${string}`;

export function personHref(id: string): PersonHref {
  return `/people/${encodeURIComponent(id)}`;
}

export function groupHref(id: string): GroupHref {
  return `/groups/${encodeURIComponent(id)}`;
}

export function postHref(id: string): PostHref {
  return `/posts/${encodeURIComponent(id)}`;
}

/**
 * A comment on its post's page, which shows it in place: a top-level `commentId`, or with
 * `replyId` a reply in that comment's thread.
 */
export function commentHref(postId: string, commentId: string, replyId?: string): PostHref {
  const search = new URLSearchParams({comment: commentId});
  if (replyId) search.set('reply', replyId);
  return `${postHref(postId)}?${search.toString()}`;
}

/** `tag` is the normalised hashtag, without '#'. */
export function hashtagHref(tag: string): HashtagHref {
  return `/hashtags/${encodeURIComponent(tag)}`;
}

/** The address of a chat conversation. */
export type ChatHref = `/chat/${string}`;

export function chatHref(id: string): ChatHref {
  return `/chat/${encodeURIComponent(id)}`;
}
