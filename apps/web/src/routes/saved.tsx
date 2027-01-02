import {
  Button,
  ButtonGroup,
  Content,
  Heading,
  IllustratedMessage,
  InlineAlert,
  ProgressCircle
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useInfiniteQuery} from '@tanstack/react-query';
import {type KeyboardEvent, useCallback, useEffect, useRef, useState} from 'react';
import {PageLayout} from '../app/PageLayout';
import {FEED_ASIDE_LABEL, FeedAside} from '../home/FeedAside';
import {errorMessage} from '../lib/errors';
import {savedPostsQuery} from '../lib/posts';
import {type RowFinder, useShowMore} from '../lib/useShowMore';
import {PostCard} from '../posts/PostCard';

// The posts, then "Show more" under them; neither widens the page.
const listArea = style({display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0});

const feedList = style({display: 'flex', flexDirection: 'column', gap: 16});

/** A saved post's article, which takes focus as a feed's articles do. */
const findArticle: RowFinder = (list, id) =>
  list.querySelector<HTMLElement>(`article[data-post-id="${CSS.escape(id)}"]`);

/**
 * The reader's saved posts, most recently saved first (Alpheratz). Only they can see it.
 *
 * The page grows with its posts and the window scrolls; "Show more saved posts" loads the next
 * page and takes focus to the first post it brought (see useShowMore), as the layout rules ask.
 * The posts are a WAI-ARIA feed: each is an article that takes focus, and Page Down and Page Up
 * move between them.
 *
 * A post removed from Saved here stays, with "Save post" in its menu, until the page is opened
 * again: nothing moves under the reader, and a mistake is one press to undo.
 *
 * From 1280px the feeds' side column sits beside the posts (FeedAside), as on Home.
 */
export function SavedPage() {
  const saved = useInfiniteQuery(savedPostsQuery);
  const posts = saved.data?.pages.flatMap(page => page.items) ?? [];
  const list = useRef<HTMLDivElement>(null);
  const {showMore, controls} = useShowMore(saved, posts, list, findArticle);

  // After a deletion, focus goes to the post that took its place.
  const order = useRef<string[]>([]);
  order.current = posts.map(post => post.id);
  const [focusAfterDelete, setFocusAfterDelete] = useState<number | null>(null);
  const onDeleted = useCallback(
    (id: string) => setFocusAfterDelete(order.current.indexOf(id)),
    []
  );
  useEffect(() => {
    if (focusAfterDelete === null) return;
    setFocusAfterDelete(null);
    const articles = list.current?.querySelectorAll<HTMLElement>('article') ?? [];
    const next = articles[Math.min(focusAfterDelete, articles.length - 1)];
    (next ?? list.current)?.focus();
  }, [focusAfterDelete]);

  let body;
  if (saved.isPending) {
    body = (
      <div className={style({display: 'flex', justifyContent: 'center', paddingY: 32})}>
        <ProgressCircle isIndeterminate aria-label="Loading your saved posts" />
      </div>
    );
  } else if (saved.isError && posts.length === 0) {
    body = (
      <IllustratedMessage styles={style({marginY: 32})}>
        <Heading level={2}>Your saved posts couldn’t be loaded</Heading>
        <Content>{errorMessage(saved.error)}</Content>
        <ButtonGroup>
          <Button variant="secondary" onPress={() => void saved.refetch()}>
            Try again
          </Button>
        </ButtonGroup>
      </IllustratedMessage>
    );
  } else if (posts.length === 0) {
    body = (
      <IllustratedMessage styles={style({marginY: 32})}>
        <Heading level={2}>Nothing saved yet</Heading>
        <Content>
          Save a post from its menu (the “…” button on the post) to find it here later.
        </Content>
      </IllustratedMessage>
    );
  } else {
    const setSize = saved.hasNextPage ? -1 : posts.length;
    body = (
      <div
        ref={list}
        role="feed"
        aria-label="Saved posts"
        aria-busy={saved.isFetchingNextPage}
        tabIndex={-1}
        onKeyDown={movesBetweenArticles}
        className={feedList}>
        {posts.map((post, index) => (
          <PostCard
            key={post.id}
            post={post}
            posInSet={index + 1}
            setSize={setSize}
            onDeleted={onDeleted}
          />
        ))}
      </div>
    );
  }

  return (
    <PageLayout
      title="Saved"
      description="Posts you’ve saved to come back to. Only you can see what you’ve saved."
      aside={<FeedAside />}
      asideLabel={FEED_ASIDE_LABEL}
      narrowAside="hide">
      <div className={listArea}>
        {body}
        {saved.hasNextPage && posts.length > 0 && (
          <div ref={controls}>
            {saved.isFetchNextPageError ? (
              <InlineAlert variant="negative">
                <Heading>More saved posts couldn’t be loaded</Heading>
                <Content>
                  {errorMessage(saved.error)}{' '}
                  <Button
                    variant="secondary"
                    isPending={saved.isFetchingNextPage}
                    onPress={showMore}>
                    Try again
                  </Button>
                </Content>
              </InlineAlert>
            ) : (
              <Button variant="secondary" isPending={saved.isFetchingNextPage} onPress={showMore}>
                Show more saved posts
              </Button>
            )}
          </div>
        )}
      </div>
    </PageLayout>
  );
}

/** Page Down and Page Up move to the next and previous post, as in the feeds. */
function movesBetweenArticles(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'PageDown' && event.key !== 'PageUp') return;
  // Inside a text field, such as a post being edited, these keys move through the text.
  const target = event.target as Element;
  if (target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) {
    return;
  }
  const articles = [...event.currentTarget.querySelectorAll<HTMLElement>('article')];
  const current = articles.findIndex(article => article.contains(target));
  if (current < 0) return;
  event.preventDefault();
  const next = articles[current + (event.key === 'PageDown' ? 1 : -1)];
  next?.focus();
  next?.scrollIntoView?.({block: 'nearest'});
}
