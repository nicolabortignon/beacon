/** The id of a comment's element, its anchor on the post's page. */
export function commentAnchorId(commentId: string): string {
  return `comment-${commentId}`;
}

/** The id of the line naming a comment's author, which names the comment when it takes focus. */
export function commentAuthorId(commentId: string): string {
  return `comment-${commentId}-author`;
}
