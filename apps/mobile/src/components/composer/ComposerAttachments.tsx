// The composer's attachments: a row of tiles, one per photo or file, each with its progress, a
// button to cancel or remove it, Retry when an upload failed and could work another time, and
// "Add description" for images. What happens is read out: each failure as it happens, and when
// everything has uploaded. Removing one moves screen-reader focus to the next (or back to the
// composer when none is left). A chat message's photos are kept in memory only, never in
// expo-image's disk cache.

import { MEDIA_LIMITS, type Attachment } from '@beacon/core';
import { ActionButton, Button, MAX_CONTENT_WIDTH, ProgressCircle, Text, TextField, useTheme } from '@beacon/ui-native';
import { Image } from 'expo-image';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, Modal, Platform, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MediaIcon } from '@/components/media/MediaIcon';
import { useMediaSource } from '@/components/media/hooks';
import { fileTypeFor, formatFileSize } from '@/lib/attachments/files';
import { attachmentsStatus, cleanAltText, focusAfterRemoval, type AttachmentTarget, type DraftAttachment } from '@/lib/attachments/state';
import type { ComposerAttachments as Attachments } from '@/lib/attachments/useComposerAttachments';
import { focusForScreenReader } from '@/lib/feedback';
import { composerTileCachePolicy, type ImageCachePolicy } from '@/lib/media/imageCache';
import { imagePathFor } from '@/lib/media/urls';

const TILE = 88;
const announce = (message: string) => AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });

function kindOf(item: DraftAttachment): 'image' | 'file' {
  return item.status === 'done' ? item.attachment.kind : item.file.kind;
}

function nameOf(item: DraftAttachment): string {
  return item.status === 'done' ? item.attachment.name : item.file.name;
}

/** "Photo 2" or "File 1": which item a button acts on, counted among its kind. */
function itemName(items: readonly DraftAttachment[], item: DraftAttachment): string {
  const kind = kindOf(item);
  const position = items.filter((other) => kindOf(other) === kind).indexOf(item) + 1;
  return `${kind === 'image' ? 'photo' : 'file'} ${position}`;
}

function statusText(item: DraftAttachment): string {
  switch (item.status) {
    case 'preparing':
      return 'getting ready';
    case 'queued':
      return 'waiting to upload';
    case 'uploading':
      return `uploading, ${Math.round(item.progress * 100)}%`;
    case 'failed':
      return `not uploaded. ${item.error.message}`;
    case 'done':
      return item.existing ? 'attached' : 'uploaded';
  }
}

export interface ComposerAttachmentsProps {
  attachments: Attachments;
  /** While the post is being sent: nothing can be changed. */
  disabled?: boolean;
  /**
   * What they go on: a post (the default) or a chat message. It picks the status line's words, and
   * where the tiles' pictures are kept (a chat message's in memory only).
   */
  target?: AttachmentTarget;
  /**
   * The last one was removed: move screen-reader focus back to the composer (its text field). Keep
   * this rendered while it's empty (it draws nothing), so it can tell.
   */
  onEmptied?: () => void;
}

export function ComposerAttachments({ attachments, disabled = false, target = 'post', onEmptied }: ComposerAttachmentsProps) {
  const theme = useTheme();
  const { spacing } = theme;
  const { items, summary, remove, retry, setAltText } = attachments;
  const [describing, setDescribing] = useState<string | null>(null);

  // After one goes, screen-reader focus moves to the one in its place (or the one before), or back
  // to the composer when none is left, rather than being lost with the tile.
  const tiles = useRef(new Map<string, ComponentRef<typeof View>>());
  const [refocusAt, setRefocusAt] = useState<number | null>(null);
  useEffect(() => {
    if (refocusAt === null) return;
    setRefocusAt(null);
    const next = focusAfterRemoval(items, refocusAt);
    if (next === null) onEmptied?.();
    else focusForScreenReader(tiles.current.get(next));
  }, [refocusAt, items, onEmptied]);

  // Read out each failure as it happens, and when the last upload has finished.
  const previous = useRef(new Map<string, DraftAttachment['status']>());
  const pendingBefore = useRef(0);
  useEffect(() => {
    for (const item of items) {
      if (item.status === 'failed' && previous.current.get(item.key) !== 'failed') announce(`${capitalise(itemName(items, item))} wasn’t uploaded. ${item.error.message}`);
    }
    if (pendingBefore.current > 0 && summary.pending === 0 && summary.failed === 0 && summary.done > 0) announce(summary.done === 1 ? 'Attachment uploaded.' : 'Attachments uploaded.');
    previous.current = new Map(items.map((item) => [item.key, item.status]));
    pendingBefore.current = summary.pending;
  }, [items, summary]);

  if (items.length === 0) return null;
  const editing = describing === null ? null : (items.find((item) => item.key === describing) ?? null);
  const status = attachmentsStatus(summary, target);
  const cachePolicy = composerTileCachePolicy(target);

  return (
    <View style={{ gap: spacing[100] }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: spacing[300], paddingTop: spacing[100] }}>
        {items.map((item, index) => (
          <Tile
            key={item.key}
            item={item}
            name={itemName(items, item)}
            disabled={disabled}
            cachePolicy={cachePolicy}
            tileRef={(node) => {
              if (node === null) tiles.current.delete(item.key);
              else tiles.current.set(item.key, node);
            }}
            onRemove={() => {
              remove(item.key);
              announce(`${capitalise(itemName(items, item))} removed.`);
              setRefocusAt(index);
            }}
            onRetry={() => retry(item.key)}
            onDescribe={() => setDescribing(item.key)}
          />
        ))}
      </ScrollView>
      <Text variant="meta" tone={summary.failed > 0 ? 'negative' : 'default'} accessibilityLiveRegion="polite">
        {status}
      </Text>
      {editing !== null ? (
        <AltTextEditor
          item={editing}
          cachePolicy={cachePolicy}
          onCancel={() => setDescribing(null)}
          onSave={(text) => {
            setAltText(editing.key, text);
            setDescribing(null);
            announce(text.trim() === '' ? 'Description removed.' : 'Description saved.');
          }}
        />
      ) : null}
    </View>
  );
}

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A picture of the item: the file on the device, or for a post being edited, its thumbnail on the server. */
function useTileSource(item: DraftAttachment): { uri: string; headers?: Readonly<Record<string, string>> } | null {
  const serverPath = item.status === 'done' && item.file === null && item.attachment.kind === 'image' ? imagePathFor(item.attachment.urls, TILE * 3) : null;
  const server = useMediaSource(serverPath);
  if (server !== null) return server;
  return item.file !== null && item.file.kind === 'image' ? { uri: item.file.uri } : null;
}

interface TileProps {
  item: DraftAttachment;
  name: string;
  disabled: boolean;
  cachePolicy: ImageCachePolicy;
  /** The tile's element for screen readers, to move focus to. */
  tileRef: (node: ComponentRef<typeof View> | null) => void;
  onRemove: () => void;
  onRetry: () => void;
  onDescribe: () => void;
}

function Tile({ item, name, disabled, cachePolicy, tileRef, onRemove, onRetry, onDescribe }: TileProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const source = useTileSource(item);
  const kind = kindOf(item);
  const file: Pick<Attachment, 'contentType' | 'name' | 'size'> =
    item.status === 'done' ? item.attachment : { contentType: item.file.mimeType, name: item.file.name, size: item.file.size ?? 0 };
  const uploading = item.status === 'uploading';
  const failed = item.status === 'failed';
  const described = item.altText.trim() !== '';

  return (
    <View style={{ width: TILE, gap: spacing[75] }}>
      <View
        ref={tileRef}
        accessible
        accessibilityLabel={`${capitalise(name)}, ${nameOf(item)}, ${statusText(item)}${described ? `, described as ${item.altText.trim()}` : ''}`}
        style={{
          width: TILE,
          height: TILE,
          borderRadius: theme.cornerRadius.medium,
          borderCurve: 'continuous',
          overflow: 'hidden',
          borderWidth: failed ? theme.borderWidth[200] : theme.borderWidth[100],
          borderColor: failed ? colors.negativeBorder : colors.gray[200],
          backgroundColor: colors.backgroundLayer1,
        }}
      >
        {kind === 'image' && source !== null ? (
          <Image source={source} contentFit="cover" cachePolicy={cachePolicy} autoplay={false} accessible={false} style={{ width: '100%', height: '100%' }} />
        ) : (
          <View style={{ flex: 1, padding: spacing[100], gap: spacing[50], justifyContent: 'center' }}>
            <MediaIcon name={fileTypeFor(file.contentType, file.name).icon} color={colors.neutralContent} size={24} />
            <Text variant="metaSmall" numberOfLines={2} style={{ color: colors.neutralContent }}>
              {file.name}
            </Text>
            {file.size > 0 ? <Text variant="meta">{formatFileSize(file.size)}</Text> : null}
          </View>
        )}
        {item.status === 'preparing' || item.status === 'queued' || uploading ? (
          <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0, 0, 0, 0.45)' }}>
            {uploading ? (
              <Text variant="metaStrong" style={{ color: 'rgb(255, 255, 255)' }}>{`${Math.round(item.progress * 100)}%`}</Text>
            ) : item.status === 'queued' ? (
              <Text variant="metaStrong" style={{ color: 'rgb(255, 255, 255)' }}>
                Waiting
              </Text>
            ) : (
              <ProgressCircle label="Getting ready" size="S" staticColor="white" />
            )}
          </View>
        ) : null}
        {uploading ? (
          <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 4, backgroundColor: 'rgba(255, 255, 255, 0.35)' }}>
            <View style={{ width: `${Math.round(item.progress * 100)}%`, height: 4, backgroundColor: colors.accentBackground }} />
          </View>
        ) : null}
        {failed ? (
          <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0, 0, 0, 0.45)' }}>
            <MediaIcon name="alert" color="rgb(255, 255, 255)" size={28} />
          </View>
        ) : null}
      </View>
      <ActionButton
        label={uploading || item.status === 'queued' || item.status === 'preparing' ? `Cancel the upload of ${name}` : `Remove ${name}`}
        disabled={disabled}
        onPress={onRemove}
        // Inside the tile, so Android (which drops touches outside a parent) gets the whole target.
        style={{ position: 'absolute', top: 0, right: 0, alignItems: 'flex-end', justifyContent: 'flex-start', padding: spacing[75] }}
      >
        <View style={{ width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.neutralBackground }}>
          <MediaIcon name="close" color={colors.backgroundBase} size={16} />
        </View>
      </ActionButton>
      {failed && item.error.retryable ? (
        <TileAction label="Retry" accessibilityLabel={`Retry ${name}`} onPress={onRetry} disabled={disabled} />
      ) : failed ? (
        <Text variant="metaSmall" tone="negative" numberOfLines={3}>
          {item.error.message}
        </Text>
      ) : kind === 'image' ? (
        <TileAction
          label={described ? 'Edit description' : 'Add description'}
          accessibilityLabel={described ? `Edit the description of ${name}` : `Add a description to ${name}`}
          onPress={onDescribe}
          disabled={disabled}
        />
      ) : null}
    </View>
  );
}

function TileAction({ label, accessibilityLabel, onPress, disabled }: { label: string; accessibilityLabel: string; onPress: () => void; disabled: boolean }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({ minHeight: theme.minTouchTarget, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
    >
      <Text variant="metaStrong" tone={disabled ? 'disabled' : 'accent'} numberOfLines={2}>
        {label}
      </Text>
    </Pressable>
  );
}

/** A sheet for an image's description: one line, at most 1,000 characters. */
interface AltTextEditorProps {
  item: DraftAttachment;
  cachePolicy: ImageCachePolicy;
  onCancel: () => void;
  onSave: (text: string) => void;
}

function AltTextEditor({ item, cachePolicy, onCancel, onSave }: AltTextEditorProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const insets = useSafeAreaInsets();
  const source = useTileSource(item);
  const [text, setText] = useState(item.altText);
  const used = Array.from(text).length;
  const left = MEDIA_LIMITS.altTextMaxLength - used;

  return (
    <Modal visible animationType="slide" presentationStyle={Platform.OS === 'ios' ? 'pageSheet' : 'fullScreen'} onRequestClose={onCancel}>
      <View style={{ flex: 1, backgroundColor: colors.backgroundBase, paddingTop: Platform.OS === 'ios' ? spacing[200] : insets.top + spacing[200] }}>
        <View style={{ width: '100%', maxWidth: MAX_CONTENT_WIDTH, alignSelf: 'center', paddingHorizontal: spacing[400], gap: spacing[300] }}>
          <Text variant="titleLg" accessibilityRole="header">
            Describe this image
          </Text>
          {source !== null ? (
            <Image
              source={source}
              contentFit="contain"
              cachePolicy={cachePolicy}
              autoplay={false}
              accessible={false}
              style={{ width: '100%', height: 160, borderRadius: theme.cornerRadius.medium }}
            />
          ) : null}
          <TextField
            label="Description"
            description={left <= 100 ? `${left.toLocaleString('en-GB')} ${left === 1 ? 'character' : 'characters'} left` : 'Say what’s in the image for people who can’t see it.'}
            value={text}
            onChangeText={(value) => setText(cleanAltText(value))}
            autoFocus
            // Wraps so a long description can be read back; Return still saves, as it stays one line.
            multiline
            returnKeyType="done"
            onSubmitEditing={() => onSave(text)}
            submitBehavior="blurAndSubmit"
          />
          <View style={{ flexDirection: 'row', gap: spacing[200] }}>
            <Button variant="secondary" onPress={onCancel} style={{ flex: 1 }}>
              Cancel
            </Button>
            <Button variant="accent" onPress={() => onSave(text)} style={{ flex: 1 }}>
              Save
            </Button>
          </View>
        </View>
      </View>
    </Modal>
  );
}
