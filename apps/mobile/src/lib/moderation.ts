// Moderation as readers meet it outside reporting (Eltanin): a post a moderator removed answers
// `GET /posts/{id}` with 410 `content_removed` to those who could read it (404 to everyone else), and
// the post screen says so in place of the post, as the web's post page does.

import { isProblem, type ApiError } from './api';

/** Beacon's own answer for a post a moderator removed; a proxy's bare 410 says nothing about the post. */
export function isRemovedByModerator(error: ApiError): boolean {
  return isProblem(error, 'content_removed');
}

/** The post screen's removed state. */
export const REMOVED_POST_COPY = {
  title: 'Removed by a moderator',
  description: 'A moderator removed this post.',
} as const;
