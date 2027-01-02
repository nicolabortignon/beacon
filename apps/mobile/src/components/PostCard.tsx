// A post in a feed: its group (on feeds that mix groups), author, time, labels and body, with a
// "More" action sheet (the person's own settings, then what the post's viewer flags allow), then its
// photos, files and link preview or its poll, and its engagement footer (reactions, comments, seen
// by). Images the body places show in it, the rest in the grid, and one viewer pages through both.

import { parseBeaconMarkdown, type ImageBlock, type Post } from '@beacon/core';
import { ActionButton, Text, useShowToast, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useRef, type ComponentRef } from 'react';
import { AccessibilityInfo, Alert, Linking, Pressable, View } from 'react-native';
import { useActionSheet } from '@/components/ActionSheetHost';
import { BeaconMarkdown, ImageAltText } from '@/components/BeaconMarkdown';
import { PollView } from '@/components/engagement/PollView';
import { PostEngagement } from '@/components/engagement/PostEngagement';
import { Icon } from '@/components/Icon';
import { MediaViewer } from '@/components/media/MediaViewer';
import { PlacedImage } from '@/components/media/PlacedImage';
import { PostMedia } from '@/components/media/PostMedia';
import { PersonAvatar } from '@/components/PersonAvatar';
import { useReportSheet } from '@/components/moderation/ReportSheet';
import { announcementsStore, mayPublishAnnouncement } from '@/lib/announcements';
import { appEvents } from '@/lib/events';
import { postMenuActions, type PostMenuAction } from '@/lib/groups';
import { deletePost, pinPost, unpinPost } from '@/lib/groupsApi';
import { usePostImages } from '@/lib/media/usePostImages';
import { POST_SETTINGS_COPY, changePostSetting, postSettingsMarker, type PostSettingsAction } from '@/lib/postSettings';
import { mayReport } from '@/lib/reports';
import { useApi, useSession } from '@/lib/session';
import { formatDateTime, formatTimeAgo, parseTime } from '@/lib/time';
import { useShowFailure } from '@/lib/toast';

type ManageAction = Exclude<PostMenuAction, PostSettingsAction>;

const MANAGE_LABELS: Readonly<Record<ManageAction, string>> = {
  edit: 'Edit post',
  pin: 'Pin post',
  unpin: 'Unpin post',
  announce: 'Make an announcement…',
  report: 'Report post',
  delete: 'Delete post',
};

const MANAGE_HINTS: Readonly<Record<ManageAction, string>> = {
  edit: 'Opens the post for editing',
  pin: 'Shows it at the top of the group’s posts',
  unpin: 'Returns it to its place among the group’s posts',
  announce: 'Pins it at the top of everyone’s Home until they acknowledge it',
  report: 'Asks why, then tells the moderators',
  delete: 'Asks you to confirm first',
};

function isSettingsAction(action: PostMenuAction): action is PostSettingsAction {
  return action in POST_SETTINGS_COPY;
}

/** Each action's label, named by what pressing it does ("Save post" or "Remove from saved"). */
function actionLabel(action: PostMenuAction): string {
  return isSettingsAction(action) ? POST_SETTINGS_COPY[action].label : MANAGE_LABELS[action];
}

function actionHint(action: PostMenuAction): string {
  return isSettingsAction(action) ? POST_SETTINGS_COPY[action].hint : MANAGE_HINTS[action];
}

/**
 * Opens a post's action sheet: the person's own settings (save, follow, mute, or their opposites),
 * then edit, pin or unpin and delete, as its viewer flags allow, "Make an announcement…" on the
 * reader's own posts in the company group when they may publish, and "Report post" on others' posts.
 */
export function usePostMenu(): (post: Post) => void {
  const api = useApi();
  const router = useRouter();
  const showSheet = useActionSheet();
  const openReport = useReportSheet();
  const userId = useSession().user?.id ?? null;
  const showToast = useShowToast();
  const showFailure = useShowFailure();

  return useCallback(
    (post: Post) => {
      const remove = async () => {
        const result = await deletePost(api, post.id);
        // Already gone counts as done.
        if (result.ok || (result.error.kind === 'http' && result.error.status === 404)) {
          appEvents.emit({ type: 'post-removed', postId: post.id });
          showToast('positive', 'Post deleted.');
        } else {
          showFailure('The post wasn’t deleted', result.error, remove);
        }
      };
      const setPinned = async (pinned: boolean) => {
        const result = pinned ? await pinPost(api, post.id) : await unpinPost(api, post.id);
        if (result.ok) {
          appEvents.emit({ type: 'post-updated', post: result.data });
          showToast('positive', pinned ? 'Post pinned.' : 'Post unpinned.');
        } else {
          showFailure(pinned ? 'The post wasn’t pinned' : 'The post wasn’t unpinned', result.error, () => setPinned(pinned));
        }
      };
      const run = (action: PostMenuAction) => {
        if (isSettingsAction(action)) {
          // Shown at once on every screen listing the post, confirmed once the server has it.
          void changePostSetting({ api, emit: appEvents.emit, announce: (message) => showToast('positive', message), fail: showFailure }, post, action);
          return;
        }
        switch (action) {
          case 'edit':
            router.push({ pathname: '/compose', params: { postId: post.id } });
            return;
          case 'pin':
          case 'unpin':
            setPinned(action === 'pin');
            return;
          case 'announce':
            router.push({ pathname: '/announcements/new', params: { postId: post.id } });
            return;
          case 'report':
            openReport({ kind: 'post', id: post.id });
            return;
          case 'delete':
            Alert.alert(
              'Delete this post?',
              'It will be removed for everyone, and this can’t be undone.',
              [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Delete', style: 'destructive', onPress: remove },
              ],
              // Back closes it on Android, as Cancel does.
              { cancelable: true },
            );
            return;
        }
      };
      // Read as the sheet opens: Home keeps the store up to date (see usePendingAnnouncementsUpdates).
      const mayAnnounce = mayPublishAnnouncement(post, userId, announcementsStore.snapshot());
      showSheet({
        title: `Post by ${post.author.displayName}`,
        actions: postMenuActions(post, { mayAnnounce, mayReport: mayReport({ authorId: post.author.id }, userId) }).map((action) => ({
          key: action,
          label: actionLabel(action),
          destructive: action === 'delete',
          accessibilityHint: actionHint(action),
          onPress: () => run(action),
        })),
      });
    },
    [api, router, showSheet, openReport, userId, showToast, showFailure],
  );
}

export interface PostCardProps {
  post: Post;
  /** On feeds that mix groups (home, hashtags); a group's own feed leaves it out. */
  showGroup: boolean;
  /** For relative times; the list updates it every minute. */
  now: number;
  onPressMore: (post: Post) => void;
  /** Screen readers move to the post (its author, who and when), once it has scrolled into place. */
  takeFocus?: boolean;
  /** Called once focus has been moved, so it isn't moved again. */
  onTookFocus?: () => void;
}

/** Long enough for a list scrolled to the top to settle before screen readers move. */
const FOCUS_AFTER_SCROLL_MS = 500;

export const PostCard = memo(function PostCard({ post, showGroup, now, onPressMore, takeFocus = false, onTookFocus }: PostCardProps) {
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  const router = useRouter();
  const blocks = useMemo(() => parseBeaconMarkdown(post.body), [post.body]);
  const created = parseTime(post.createdAt);
  const edited = post.editedAt !== null;
  const timeText = [created === null ? null : formatTimeAgo(created, now), edited ? 'edited' : null].filter((part) => part !== null).join(' · ');
  const spokenTime = created === null ? null : `posted ${formatTimeAgo(created, now)}, ${formatDateTime(created)}`;
  // "Make an announcement…" is only ever on the reader's own posts, which they can always delete, so
  // the button is there whenever it would be offered.
  const hasActions = postMenuActions(post).length > 0;
  // "Muted", for the reader only: why the post's comments and mentions don't reach them.
  const marker = postSettingsMarker(post.viewer);

  const showToast = useShowToast();
  const openLink = useCallback(
    (href: string) => {
      Linking.openURL(href).catch(() => showToast('negative', 'Couldn’t open the link'));
    },
    [showToast],
  );
  const openPerson = useCallback((userId: string) => router.push({ pathname: '/people/[id]', params: { id: userId } }), [router]);
  const openHashtag = useCallback((tag: string) => router.push({ pathname: '/hashtags/[tag]', params: { tag } }), [router]);

  // An image block shows the post's image it places, or its alt text when it isn't one of them.
  const images = usePostImages(blocks, post.attachments);
  const { placedImage, isFirstPlacement, openPlaced } = images;
  const viewerCount = images.viewerImages.length;
  const renderImage = useCallback(
    (block: ImageBlock, key: number) => {
      const image = placedImage(block.attachmentId);
      if (image === undefined || !isFirstPlacement(block)) return <ImageAltText key={key} block={block} />;
      return <PlacedImage key={key} image={image} alt={block.alt} viewerCount={viewerCount} onPress={() => openPlaced(block.attachmentId)} />;
    },
    [placedImage, isFirstPlacement, openPlaced, viewerCount],
  );

  // The author's link says who wrote it, and when: screen readers start there.
  const authorLink = useRef<ComponentRef<typeof Pressable>>(null);
  useEffect(() => {
    if (!takeFocus) return;
    const timer = setTimeout(() => {
      if (authorLink.current !== null) AccessibilityInfo.sendAccessibilityEvent(authorLink.current, 'focus');
      onTookFocus?.();
    }, FOCUS_AFTER_SCROLL_MS);
    return () => clearTimeout(timer);
  }, [takeFocus, onTookFocus]);

  return (
    <View style={{ backgroundColor: colors.backgroundLayer1, borderRadius: cornerRadius.large, borderCurve: 'continuous', padding: spacing[300], gap: spacing[200] }}>
      {showGroup || post.pinned || marker !== null ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing[200], marginTop: -spacing[100], marginBottom: -spacing[100] }}>
          {showGroup ? (
            <Pressable
              accessibilityRole="link"
              accessibilityLabel={`In ${post.group.name}`}
              accessibilityHint="Opens the group"
              onPress={() => router.push({ pathname: '/groups/[id]', params: { id: post.group.id } })}
              style={({ pressed }) => ({
                flexShrink: 1,
                flexDirection: 'row',
                alignItems: 'center',
                gap: spacing[100],
                minHeight: theme.minTouchTarget,
                borderRadius: cornerRadius.medium,
                paddingHorizontal: spacing[100],
                marginLeft: -spacing[100],
                backgroundColor: pressed ? colors.gray[200] : 'transparent',
              })}
            >
              <Icon name="groups" color={colors.neutralSubduedContent} size={16} />
              <Text variant="metaStrong" style={{ flexShrink: 1, color: colors.neutralContent }}>
                {post.group.name}
              </Text>
            </Pressable>
          ) : null}
          {post.pinned || marker !== null ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', columnGap: spacing[200], marginLeft: showGroup ? 'auto' : 0 }}>
              {post.pinned ? (
                <View accessible accessibilityLabel="Pinned post" style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[75], minHeight: theme.minTouchTarget }}>
                  <Icon name="pin" color={colors.neutralSubduedContent} size={16} />
                  <Text variant="meta">Pinned</Text>
                </View>
              ) : null}
              {marker !== null ? (
                <View accessible accessibilityLabel={marker.spoken} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[75], minHeight: theme.minTouchTarget }}>
                  <Icon name={marker.icon} color={colors.neutralSubduedContent} size={16} />
                  <Text variant="meta">{marker.text}</Text>
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing[200] }}>
        <Pressable
          ref={authorLink}
          accessibilityRole="link"
          accessibilityLabel={[post.author.displayName, spokenTime, edited ? 'edited' : null].filter((part) => part !== null).join(', ')}
          accessibilityHint="Opens their profile"
          onPress={() => openPerson(post.author.id)}
          style={({ pressed }) => ({
            flex: 1,
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing[200],
            minHeight: theme.minTouchTarget,
            borderRadius: cornerRadius.medium,
            backgroundColor: pressed ? colors.gray[200] : 'transparent',
          })}
        >
          <PersonAvatar person={post.author} size={40} />
          <View style={{ flex: 1, gap: spacing[25] }}>
            <Text variant="titleSm">{post.author.displayName}</Text>
            {timeText !== '' ? <Text variant="meta">{timeText}</Text> : null}
          </View>
        </Pressable>
        {hasActions ? (
          <ActionButton
            label={`More actions for the post by ${post.author.displayName}`}
            accessibilityHint="Opens a list of actions"
            onPress={() => onPressMore(post)}
            style={{ marginRight: -spacing[100], marginTop: -spacing[50] }}
          >
            <Icon name="more" color={colors.neutralContent} />
          </ActionButton>
        ) : null}
      </View>
      {/* A post of photos or files alone has no body. */}
      {blocks.length > 0 ? <BeaconMarkdown blocks={blocks} onPressLink={openLink} onPressMention={openPerson} onPressHashtag={openHashtag} renderImage={renderImage} /> : null}
      {/* Media or a poll, never both. */}
      <PostMedia post={post} images={images.grid} onOpenImage={images.openGrid} />
      {post.poll !== null ? <PollView post={post} poll={post.poll} /> : null}
      <PostEngagement post={post} />
      {images.viewerIndex !== null ? <MediaViewer images={images.viewerImages} initialIndex={images.viewerIndex} onClose={images.closeViewer} /> : null}
    </View>
  );
});
