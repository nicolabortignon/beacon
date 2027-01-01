// A link preview, fetched and stored by the server: its image (from the server, never the linked
// site), the site name in Geist Mono, the title and a short description, all as plain text. On a
// post the whole card is one link that opens the system browser; in the composer it has a remove
// button instead.

import type { LinkPreview } from '@beacon/core';
import { ActionButton, ProgressCircle, Text, useTheme } from '@beacon/ui-native';
import { Image } from 'expo-image';
import type { ReactNode } from 'react';
import { Alert, Linking, Pressable, View } from 'react-native';
import { safeLinkHref } from '@/lib/markdown/renderModel';
import { useMediaSource, useReduceMotion } from './hooks';
import { MediaIcon } from './MediaIcon';

/** Images at least this much wider than tall go on top; others sit beside the text. */
const WIDE = 1.5;
const WIDE_IMAGE_MAX_HEIGHT = 200;
const SIDE_IMAGE = 88;

/** The address to open, or null unless it's plain http(s). */
function webHref(url: string): string | null {
  const href = safeLinkHref(url);
  return href !== null && /^https?:/.test(href) ? href : null;
}

/** "example.org", for naming the card when the site gave no name or title. */
function hostOf(url: string): string {
  return /^https?:\/\/([^/?#:]+)/i.exec(url)?.[1] ?? url;
}

export interface LinkPreviewCardProps {
  preview: LinkPreview;
  /** In the composer: shows "Remove link preview", and the card doesn't open the link. */
  onRemove?: () => void;
}

export function LinkPreviewCard({ preview, onRemove }: LinkPreviewCardProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const reduceMotion = useReduceMotion();
  const source = useMediaSource(preview.image?.url ?? null);
  const image = preview.image;
  const wide = image !== null && image.width / image.height >= WIDE;
  const title = preview.title ?? (preview.siteName === null ? hostOf(preview.url) : null);
  const name = [preview.title, preview.siteName ?? hostOf(preview.url)].filter((part) => part !== null).join(', ');

  const picture =
    image !== null && source !== null ? (
      <Image
        source={source}
        placeholder={image.placeholder !== null ? { thumbhash: image.placeholder } : undefined}
        placeholderContentFit="cover"
        contentFit="cover"
        transition={reduceMotion ? 0 : 150}
        autoplay={false}
        accessible={false}
        style={
          wide
            ? { width: '100%', aspectRatio: Math.max(WIDE, image.width / image.height), maxHeight: WIDE_IMAGE_MAX_HEIGHT }
            : { width: SIDE_IMAGE, height: SIDE_IMAGE, borderRadius: theme.cornerRadius.small }
        }
      />
    ) : null;

  const text = (
    <View style={{ flex: 1, gap: spacing[50], paddingRight: onRemove !== undefined && !wide ? theme.minTouchTarget - spacing[200] : 0 }}>
      {preview.siteName !== null ? (
        <Text variant="meta" numberOfLines={1}>
          {preview.siteName}
        </Text>
      ) : null}
      {title !== null ? (
        <Text variant="titleSm" numberOfLines={2}>
          {title}
        </Text>
      ) : null}
      {preview.description !== null ? (
        <Text variant="bodySm" tone="subdued" numberOfLines={2}>
          {preview.description}
        </Text>
      ) : null}
    </View>
  );

  const body: ReactNode = wide ? (
    <>
      {picture}
      <View style={{ padding: spacing[200] }}>{text}</View>
    </>
  ) : (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[200], padding: spacing[200] }}>
      {picture}
      {text}
    </View>
  );

  const frame = {
    borderRadius: theme.cornerRadius.medium,
    borderCurve: 'continuous' as const,
    borderWidth: theme.borderWidth[100],
    borderColor: colors.gray[200],
    overflow: 'hidden' as const,
  };

  if (onRemove !== undefined) {
    return (
      <View style={[frame, { backgroundColor: colors.backgroundBase }]} accessible={false}>
        <View accessible accessibilityLabel={`Link preview: ${name}`}>
          {body}
        </View>
        <ActionButton
          label="Remove link preview"
          accessibilityHint="The post goes without it"
          onPress={onRemove}
          style={{ position: 'absolute', top: spacing[50], right: spacing[50], backgroundColor: wide ? 'rgba(0, 0, 0, 0.55)' : undefined }}
        >
          <MediaIcon name="close" color={wide ? 'rgb(255, 255, 255)' : colors.neutralContent} size={20} />
        </ActionButton>
      </View>
    );
  }

  const href = webHref(preview.url);
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={name}
      accessibilityHint="Opens in your browser"
      disabled={href === null}
      onPress={() => {
        if (href !== null) Linking.openURL(href).catch(() => Alert.alert('Couldn’t open the link', href, undefined, { cancelable: true }));
      }}
      style={({ pressed }) => [frame, { backgroundColor: pressed ? colors.gray[200] : colors.backgroundBase }]}
    >
      {body}
    </Pressable>
  );
}

/** The composer's card while the server is being asked, so the layout doesn't jump when it arrives. */
export function LinkPreviewLoading() {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.spacing[200],
        minHeight: theme.minTouchTarget,
        padding: theme.spacing[200],
        borderRadius: theme.cornerRadius.medium,
        borderWidth: theme.borderWidth[100],
        borderColor: theme.colors.gray[200],
      }}
    >
      <ProgressCircle label="Loading the link preview" />
      <Text variant="meta">Loading the link preview…</Text>
    </View>
  );
}
