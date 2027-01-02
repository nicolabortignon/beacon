// A file attached to a post: its type icon, name and size (in Geist Mono). A tap downloads it with
// the session token and opens the share sheet, from which it can be saved or opened in an app. While
// another file's share sheet is open, a downloaded file says it's waiting.

import type { Attachment } from '@beacon/core';
import { ProgressCircle, Text, useTheme } from '@beacon/ui-native';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Alert, Pressable, View, type AccessibilityActionEvent, type AccessibilityActionInfo } from 'react-native';
import { fileTypeFor, formatFileSize, spokenFileSize } from '@/lib/attachments/files';
import { prefixedLabel } from '@/lib/media/grid';
import { shareAttachment, type ShareResult, type ShareStage } from '@/lib/media/download';
import { failureDialog } from '@/lib/messages';
import { useApi } from '@/lib/session';
import { MediaIcon } from './MediaIcon';

export interface FileAttachmentRowProps {
  file: Attachment;
  /** Said before the row's label: a chat message's label, when nothing else of it shows. */
  labelPrefix?: string | null;
  /** A long press: a chat message's actions sheet. */
  onLongPress?: () => void;
  /** A chat message's actions, offered by the row when it stands for the message (with `labelPrefix`). */
  accessibilityActions?: readonly AccessibilityActionInfo[];
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void;
  /** The row's element: a chat message's, when it stands for the message, for moving screen-reader focus to it. */
  focusRef?: (node: ComponentRef<typeof View> | null) => void;
}

export function FileAttachmentRow({ file, labelPrefix = null, onLongPress, accessibilityActions, onAccessibilityAction, focusRef }: FileAttachmentRowProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const api = useApi();
  const type = fileTypeFor(file.contentType, file.name);
  const [stage, setStage] = useState<ShareStage | null>(null);
  const running = useRef<AbortController | null>(null);

  // A download for a row that has gone (the post scrolled away, the screen closed) stops.
  useEffect(() => () => running.current?.abort(), []);

  const open = async () => {
    if (running.current !== null) return;
    const controller = new AbortController();
    running.current = controller;
    setStage({ kind: 'downloading', progress: 0 });
    let result: ShareResult = { ok: false, reason: 'share' };
    try {
      result = await shareAttachment(api, file, { signal: controller.signal, onStage: setStage });
    } catch {
      // Reported below, like a share sheet that didn't open.
    } finally {
      // Whatever happened, the row takes taps again.
      running.current = null;
      setStage(null);
    }
    if (controller.signal.aborted || result.ok) return;
    if (result.reason === 'unavailable') {
      Alert.alert('Sharing isn’t available', 'This device can’t open the share sheet.', undefined, { cancelable: true });
      return;
    }
    if (result.reason === 'share') {
      Alert.alert('Couldn’t open the share sheet', 'Try again in a moment.', undefined, { cancelable: true });
      return;
    }
    const dialog = result.reason === 'download' ? failureDialog('Couldn’t download the file', result.error) : { title: 'Couldn’t download the file', message: 'Its address isn’t on your Beacon server.' };
    if (dialog !== null) Alert.alert(dialog.title, dialog.message, undefined, { cancelable: true });
  };

  // Busy until its share sheet opens; the sheet then covers the screen.
  const busy = stage !== null && stage.kind !== 'sharing';
  const percent = stage?.kind === 'downloading' ? `${Math.round(stage.progress * 100)}%` : null;
  const waiting = stage?.kind === 'waiting';
  const detail = percent !== null ? `Downloading… ${percent}` : waiting ? 'Waiting…' : formatFileSize(file.size);
  const spokenStage = percent !== null ? `Downloading, ${percent}` : waiting ? 'Waiting for the share sheet' : null;

  return (
    <Pressable
      ref={focusRef}
      accessibilityRole="button"
      accessibilityLabel={prefixedLabel(labelPrefix, `${type.label}, ${file.name}, ${spokenFileSize(file.size)}`)}
      accessibilityHint="Downloads the file and opens the share sheet"
      accessibilityState={{ busy }}
      accessibilityValue={spokenStage !== null ? { text: spokenStage } : undefined}
      accessibilityActions={accessibilityActions}
      onAccessibilityAction={onAccessibilityAction}
      onPress={open}
      onLongPress={onLongPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing[200],
        minHeight: Math.max(theme.minTouchTarget, 56),
        paddingHorizontal: spacing[200],
        paddingVertical: spacing[100],
        borderRadius: theme.cornerRadius.medium,
        borderCurve: 'continuous',
        borderWidth: theme.borderWidth[100],
        borderColor: colors.gray[200],
        backgroundColor: pressed ? colors.gray[200] : colors.backgroundBase,
      })}
    >
      <MediaIcon name={type.icon} color={colors.neutralContent} size={28} />
      <View style={{ flex: 1, gap: spacing[25] }}>
        <Text variant="ui" numberOfLines={2} style={{ color: colors.neutralContent }}>
          {file.name}
        </Text>
        <Text variant="meta">{detail}</Text>
      </View>
      {busy ? <ProgressCircle label={waiting ? 'Waiting for the share sheet' : 'Downloading the file'} size="S" /> : <MediaIcon name="share" color={colors.neutralSubduedContent} size={20} />}
    </Pressable>
  );
}
