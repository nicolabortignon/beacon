import type {Post} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Content,
  Heading,
  IllustratedMessage,
  InlineAlert,
  ProgressCircle,
  Skeleton,
  Text
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {
  type InfiniteData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient
} from '@tanstack/react-query';
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState
} from 'react';
import {errorMessage} from '../lib/errors';
import {problemOf} from '../lib/http';
import {
  FEED_POLL_MS,
  type FeedPageData,
  type FeedSource,
  feedQuery,
  forgetGroupPosts,
  isNewer,
  latestPostsQuery,
  postsApi,
  unseenPosts,
  wasAddedHere
} from '../lib/posts';
import {useCurrentUser} from '../lib/session';
import {useUnsentPosts} from '../lib/unsent';
import {useLivePollInterval} from '../live';
import {announce} from '../ui/announce';
import {PostCard} from './PostCard';
import {UnsentPostCard} from './UnsentPostCard';
import {metadata} from './RelativeTime';
import {useInView} from './useInView';

const feedList = style({display: 'flex', flexDirection: 'column', gap: 16});

const newPostsBar = style({
  position: 'sticky',
  top: 64,
  zIndex: 1,
  display: 'flex',
  justifyContent: 'center',
  height: 0,
  overflow: 'visible'
});

const skeletonCard = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  padding: 16,
  borderRadius: 'lg',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-200'
});

const visuallyHidden = style({
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap'
});

/** How close to the end of the feed (in posts) the next page starts loading. */
const LOAD_AHEAD = 3;

export interface FeedProps {
  source: FeedSource;
  /** The feed's accessible name, e.g. "Home feed". */
  label: string;
  /** Shown when the feed has no posts at all. */
  emptyState: ReactNode;
  /** Whether posts show which group they're in (not inside a group). */
  showGroup?: boolean;
  /** Shown instead of the generic error when the first page fails, if it returns something. */
  renderError?: (error: Error) => ReactNode;
}

/**
 * A feed of posts, newest first, following the WAI-ARIA feed pattern: each post is an article
 * that takes focus, Page Down and Page Up move between them, and Control+End and Control+Home
 * leave the feed. More posts load as the reader nears the end.
 *
 * While it's open, the feed checks for new posts as the realtime stream says they're written
 * (every minute while it isn't live, and when the window regains focus), and offers an "N new
 * posts" button rather than moving what the reader is looking at. The home feed also marks where
 * the reader last looked, and moves that mark once they've seen the newest post.
 */
export function Feed({source, label, emptyState, showGroup = true, renderError}: FeedProps) {
  const queryClient = useQueryClient();
  const feed = useInfiniteQuery(feedQuery(source));
  const feedRef = useRef<HTMLDivElement>(null);
  const readerId = useCurrentUser()?.id;

  // A 403 or 404 means the reader may no longer see these posts (they left the group, were
  // removed, or it went): the cached ones go too, from this feed and the others.
  const refusal = problemOf(feed.error)?.status;
  const isRefused = feed.isError && (refusal === 403 || refusal === 404);
  const hasCachedPosts = feed.data !== undefined;
  const refusedGroupId = source.kind === 'group' && isRefused ? source.groupId : null;
  useEffect(() => {
    // Only while there's something cached to forget: forgetting refetches, and that answer
    // (refused again, with nothing cached) must not start it all over.
    if (refusedGroupId !== null && hasCachedPosts) forgetGroupPosts(queryClient, refusedGroupId);
  }, [queryClient, refusedGroupId, hasCachedPosts]);

  const firstPage = feed.data?.pages[0];
  const pinned = firstPage?.pinned ?? [];
  const items = feed.data?.pages.flatMap(page => page.items) ?? [];
  // The reader's posts that aren't published yet (or were refused) come above the others.
  const unsent = useUnsentPosts(source);
  const posts = [...pinned, ...items];
  const total = posts.length + unsent.length;

  // The posts shown before the reader asked for the new ones: focus goes to the first post that
  // isn't one of them.
  const [focusNewAfterRefresh, setFocusNewAfterRefresh] = useState<ReadonlySet<string> | null>(
    null
  );
  async function showNewPosts() {
    const shownBefore = new Set(order.current);
    // Back to the first page only, refreshed, with the reader taken to the first new post.
    queryClient.setQueryData<InfiniteData<FeedPageData, string | null>>(
      feedQuery(source).queryKey,
      data => data && {pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1)}
    );
    const {data} = await feed.refetch();
    if (data?.pages[0]) {
      queryClient.setQueryData(latestPostsQuery(source).queryKey, data.pages[0]);
    }
    setFocusNewAfterRefresh(shownBefore);
  }
  useEffect(() => {
    if (!focusNewAfterRefresh) return;
    setFocusNewAfterRefresh(null);
    const articles = [...(feedRef.current?.querySelectorAll<HTMLElement>('article') ?? [])];
    const first =
      articles.find(article => !focusNewAfterRefresh.has(article.dataset.postId ?? '')) ??
      articles[0];
    first?.scrollIntoView?.({block: 'center'});
    first?.focus();
  }, [focusNewAfterRefresh]);

  // The "seen" marker (home feed only): where the reader last looked, from before this visit.
  const seenPostId = source.kind === 'home' ? (firstPage?.seenPostId ?? null) : null;
  const dividerIndex = unreadDividerIndex(items, seenPostId, readerId);
  const newestFetched = items.find(post => !wasAddedHere(post));
  const markSeen = useMutation({mutationFn: postsApi.markSeen});
  const marked = useRef<string | null>(null);
  const shouldMarkSeen =
    source.kind === 'home' &&
    newestFetched !== undefined &&
    marked.current !== newestFetched.id &&
    (seenPostId === null || isNewer(newestFetched.id, seenPostId));
  const watchNewest = useInView(
    () => {
      if (!newestFetched || marked.current === newestFetched.id) return;
      marked.current = newestFetched.id;
      markSeen.mutate(newestFetched.id);
    },
    {enabled: shouldMarkSeen}
  );

  // Loading more as the end comes into view, or as focus nears it.
  const loadMore = () => {
    if (feed.hasNextPage && !feed.isFetchingNextPage && !feed.isFetchNextPageError) {
      void feed.fetchNextPage({cancelRefetch: false});
    }
  };
  const watchEnd = useInView(loadMore, {enabled: feed.hasNextPage, rootMargin: '600px'});

  // When a post that wasn't published goes out after all, focus moves to it, unless the reader
  // has moved on.
  const [postToFocus, setPostToFocus] = useState<string | null>(null);
  useEffect(() => {
    if (postToFocus === null) return;
    const article = feedRef.current?.querySelector<HTMLElement>(
      `[data-post-id="${postToFocus}"]`
    );
    if (!article) return;
    setPostToFocus(null);
    const active = document.activeElement;
    if (!active || active === document.body || feedRef.current?.contains(active)) article.focus();
  });

  // After a deletion, focus goes to the post that took its place. (The order is read through a
  // ref, so that the callback stays the same and the cards don't render again for it.)
  const [focusIndexAfterDelete, setFocusIndexAfterDelete] = useState<number | null>(null);
  const order = useRef<string[]>([]);
  order.current = [...pinned, ...unsent, ...items].map(post => post.id);
  const focusAfterRemoving = useCallback(
    (id: string) => setFocusIndexAfterDelete(order.current.indexOf(id)),
    []
  );
  useEffect(() => {
    if (focusIndexAfterDelete === null) return;
    setFocusIndexAfterDelete(null);
    const articles = feedRef.current?.querySelectorAll<HTMLElement>('article') ?? [];
    const next = articles[Math.min(focusIndexAfterDelete, articles.length - 1)];
    (next ?? feedRef.current)?.focus();
  }, [focusIndexAfterDelete]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // Inside a text field, such as a post being edited, these keys move through the text.
    if (isTextEntry(event.target)) return;
    const articles = [...(feedRef.current?.querySelectorAll<HTMLElement>('article') ?? [])];
    const current = articles.findIndex(article => article.contains(event.target as Node));
    if (event.key === 'PageDown' || event.key === 'PageUp') {
      if (current < 0) return;
      event.preventDefault();
      const next = articles[current + (event.key === 'PageDown' ? 1 : -1)];
      next?.focus();
      next?.scrollIntoView?.({block: 'nearest'});
    } else if ((event.ctrlKey || event.metaKey) && (event.key === 'End' || event.key === 'Home')) {
      event.preventDefault();
      focusOutside(feedRef.current, event.key === 'End' ? 'after' : 'before');
    }
  }

  // Without posts to show them among, unsent posts still show, above whatever is.
  const unsentAlone = unsent.length > 0 && (
    <div className={feedList}>
      {unsent.map(post => (
        <UnsentPostCard
          key={post.id}
          unsent={post}
          showGroup={showGroup}
          onPosted={setPostToFocus}
        />
      ))}
    </div>
  );
  if (feed.isPending) {
    return (
      <div className={feedList}>
        {unsentAlone}
        <FeedSkeleton label={label} />
      </div>
    );
  }
  if (feed.isError && (!feed.data || isRefused)) {
    return (
      <div className={feedList}>
        {unsentAlone}
        {renderError?.(feed.error) ?? (
          <IllustratedMessage styles={style({marginY: 32})}>
            <Heading>Posts couldn’t be loaded</Heading>
            <Content>{errorMessage(feed.error)}</Content>
            <ButtonGroup>
              <Button variant="secondary" onPress={() => void feed.refetch()}>
                Try again
              </Button>
            </ButtonGroup>
          </IllustratedMessage>
        )}
      </div>
    );
  }
  if (total === 0) return <>{emptyState}</>;

  const setSize = feed.hasNextPage ? -1 : total;
  return (
    <div className={style({display: 'flex', flexDirection: 'column', gap: 16})}>
      {firstPage && (
        <NewPostsButton
          source={source}
          firstPage={firstPage}
          readerId={readerId}
          updatedAt={feed.dataUpdatedAt}
          isRefreshing={feed.isRefetching}
          onPress={() => void showNewPosts()}
        />
      )}
      <div
        ref={feedRef}
        role="feed"
        aria-label={label}
        aria-busy={feed.isFetchingNextPage || feed.isRefetching}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onFocus={event => {
          const index = posts.findIndex(post =>
            (event.target as HTMLElement).closest(`[data-post-id="${post.id}"]`)
          );
          if (index >= posts.length - LOAD_AHEAD) loadMore();
        }}
        className={feedList}>
        {pinned.map((post, index) => (
          <PostCard
            key={post.id}
            post={post}
            showGroup={showGroup}
            posInSet={index + 1}
            setSize={setSize}
            onDeleted={focusAfterRemoving}
          />
        ))}
        {unsent.map((post, index) => (
          <UnsentPostCard
            key={post.id}
            unsent={post}
            showGroup={showGroup}
            posInSet={pinned.length + index + 1}
            setSize={setSize}
            onPosted={setPostToFocus}
            onDiscarded={() => focusAfterRemoving(post.id)}
          />
        ))}
        {items.map((post, index) => {
          const position = pinned.length + unsent.length + index;
          return (
            <PostCard
              key={post.id}
              post={post}
              showGroup={showGroup}
              posInSet={position + 1}
              setSize={setSize}
              articleRef={post.id === newestFetched?.id ? watchNewest : undefined}
              isFirstNew={index === dividerIndex}
              onDeleted={focusAfterRemoving}
            />
          );
        })}
      </div>
      <div ref={watchEnd} />
      {feed.isFetchingNextPage && (
        <div className={style({display: 'flex', justifyContent: 'center'})}>
          <ProgressCircle isIndeterminate aria-label="Loading more posts" />
        </div>
      )}
      {feed.isFetchNextPageError && (
        <InlineAlert variant="negative">
          <Heading>More posts couldn’t be loaded</Heading>
          <Content>
            {errorMessage(feed.error)}{' '}
            <Button variant="secondary" onPress={() => void feed.fetchNextPage()}>
              Try again
            </Button>
          </Content>
        </InlineAlert>
      )}
      {!feed.hasNextPage && (
        <p className={style({margin: 0, textAlign: 'center'})}>
          <span className={metadata}>You’re all caught up.</span>
        </p>
      )}
    </div>
  );
}

/**
 * Checks the feed's newest page in the background and, when it has posts the feed doesn't show,
 * offers a button to show them, with how many: "3 new posts". It checks when the realtime stream
 * says a post was written (live/routing.ts), every minute while the stream isn't live (every five
 * while it is, in case), and when the window regains focus. Mounted only once the feed has loaded,
 * so the check starts from the feed's own first page instead of asking for it again.
 *
 * Screen readers hear about new posts once, when the button appears; more arriving while it's
 * there only change its count.
 */
function NewPostsButton({
  source,
  firstPage,
  readerId,
  updatedAt,
  isRefreshing,
  onPress
}: {
  source: FeedSource;
  firstPage: FeedPageData;
  readerId: string | undefined;
  updatedAt: number;
  isRefreshing: boolean;
  onPress: () => void;
}) {
  const refetchInterval = useLivePollInterval(FEED_POLL_MS);
  const latest = useQuery({
    ...latestPostsQuery(source),
    initialData: firstPage,
    initialDataUpdatedAt: updatedAt,
    refetchInterval
  });
  const count = unseenPosts(firstPage, latest.data.items, readerId).length;
  // A whole page of them, with more beyond: there may be more than the page holds.
  const isPageFull = count === latest.data.items.length && latest.data.nextCursor !== null;
  const announced = useRef(false);
  useEffect(() => {
    if (count === 0) {
      announced.current = false;
    } else if (!announced.current) {
      announced.current = true;
      announce(newPostsMessage(count, isPageFull));
    }
  }, [count, isPageFull]);
  if (count === 0) return null;
  return (
    <div className={newPostsBar}>
      {/* Not accent: that's the composer's Post, when there is one. */}
      <Button variant="primary" isPending={isRefreshing} onPress={onPress}>
        {isPageFull ? `${count}+ new posts` : count === 1 ? '1 new post' : `${count} new posts`}
      </Button>
    </div>
  );
}

/** What screen readers hear when new posts appear: "3 new posts are available." */
function newPostsMessage(count: number, isPageFull: boolean): string {
  if (isPageFull) return `${count} or more new posts are available.`;
  return count === 1 ? '1 new post is available.' : `${count} new posts are available.`;
}

/**
 * Where the "New since you last looked" divider goes: above the first post at or below the
 * marker, among `items` (newest first). Null when there's nothing new above it, or no marker.
 * The reader's own posts (`readerId`, or added by this tab) aren't news to them.
 */
export function unreadDividerIndex(
  items: readonly Post[],
  seenPostId: string | null,
  readerId?: string
): number | null {
  if (seenPostId === null) return null;
  const index = items.findIndex(post => !isNewer(post.id, seenPostId));
  if (index <= 0) return null;
  const isNews = (post: Post) => !wasAddedHere(post) && post.author.id !== readerId;
  return items.slice(0, index).some(isNews) ? index : null;
}

/** Placeholder posts while the first page loads. Screen readers hear "Loading posts" instead. */
function FeedSkeleton({label}: {label: string}) {
  return (
    <div className={feedList}>
      <div role="status" className={visuallyHidden}>
        {`Loading ${label.toLowerCase()}…`}
      </div>
      <div aria-hidden="true" className={feedList}>
        <Skeleton isLoading>
          {[0, 1, 2].map(index => (
            <div key={index} className={skeletonCard}>
              <Text>Author name · Group name</Text>
              <Text>A few lines of a post that is on its way. A few lines of a post.</Text>
              <Text>Another line of the post that is on its way.</Text>
            </div>
          ))}
        </Skeleton>
      </div>
    </div>
  );
}

/** Whether `target` takes typing: an input, a text area or editable content. */
function isTextEntry(target: EventTarget): boolean {
  return (
    target instanceof Element &&
    target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !==
      null
  );
}

/** Focuses the first focusable element after (or before) `container`, for Control+End/Home. */
function focusOutside(container: HTMLElement | null, where: 'before' | 'after') {
  if (!container) return;
  const focusable = [
    ...document.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), textarea, select, ' +
        '[tabindex]:not([tabindex="-1"]), [contenteditable="true"]'
    )
  ].filter(element => !container.contains(element));
  const target =
    where === 'after'
      ? focusable.find(
          element =>
            container.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING
        )
      : focusable.findLast(
          element =>
            container.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_PRECEDING
        );
  target?.focus();
}
