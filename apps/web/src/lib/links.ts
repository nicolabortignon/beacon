import {type DirectoryFilters, directoryFilters} from '@beacon/core';
import {defaultStringifySearch} from '@tanstack/react-router';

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

/** The People directory filtered by a department or a location (or both), or all of it. */
export type DirectoryHref = '/people' | `/people?${string}`;

/**
 * The People directory filtered: `/people?department=Engines`. Written as the router writes its
 * addresses, so a value that reads as JSON ("123") comes back as the same text.
 */
export function directoryHref(filters: DirectoryFilters): DirectoryHref {
  const query = defaultStringifySearch(directoryFilters(filters)).replace(/^\?/, '');
  return query === '' ? '/people' : `/people?${query}`;
}
