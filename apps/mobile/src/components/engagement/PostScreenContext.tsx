// Tells a post card it's on its own post's screen, where "N comments" is already showing and
// "Comment" moves to the comment bar instead of opening the post. Lets the post screen change what
// the card's footer does without new props on the shared PostCard.

import { createContext, useContext } from 'react';

export interface PostScreenValue {
  readonly postId: string;
  /** Puts the caret in the comment bar. */
  readonly focusCommentBar: () => void;
}

export const PostScreenContext = createContext<PostScreenValue | null>(null);

/** The post screen's value when the card shows that screen's post; null in feeds. */
export function usePostScreen(postId: string): PostScreenValue | null {
  const value = useContext(PostScreenContext);
  return value !== null && value.postId === postId ? value : null;
}
