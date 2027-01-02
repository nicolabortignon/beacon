// The composer toolbar's "Add photos or files": an action sheet with the photo library, the camera
// and the document picker. Each picker opens once the sheet has gone (iOS can't present over a
// sheet that's still leaving). Off while the post has a poll or already has 10 attachments. The chat
// composer has it too, for a message's attachments.

import { MEDIA_LIMITS } from '@beacon/core';
import { ActionButton, useTheme } from '@beacon/ui-native';
import { Alert, Linking } from 'react-native';
import { useActionSheet } from '@/components/ActionSheetHost';
import { MediaIcon } from '@/components/media/MediaIcon';
import { limitNotice, type AttachmentTarget } from '@/lib/attachments/state';
import type { ComposerAttachments, PickedFile } from '@/lib/attachments/useComposerAttachments';
import { pickFiles, pickPhotos, takePhoto } from '@/lib/attachments/native';

export interface AttachButtonProps {
  attachments: ComposerAttachments;
  /** False while the post has a poll or already has 10 attachments; by default, while there's room. */
  canAttach?: boolean;
  /** What they go on, for the words: a post (the default) or a chat message. */
  target?: AttachmentTarget;
  /** The person can't post here, or the post is being sent. */
  disabled?: boolean;
}

export function AttachButton({ attachments, canAttach = attachments.remaining > 0, target = 'post', disabled = false }: AttachButtonProps) {
  const theme = useTheme();
  const showSheet = useActionSheet();
  const off = disabled || !canAttach;

  const add = (files: readonly PickedFile[] | null) => {
    if (files === null || files.length === 0) return;
    const dropped = attachments.add(files);
    if (dropped > 0) Alert.alert('Not everything was added', limitNotice(dropped, target), undefined, { cancelable: true });
  };

  const camera = async () => {
    const result = await takePhoto();
    switch (result.kind) {
      case 'photo':
        add([result.photo]);
        return;
      case 'denied':
        // Said no just now: nothing more to say. Said no before: only Settings can change it.
        if (!result.canAskAgain) {
          Alert.alert(
            'Camera access is off',
            `To take photos for your ${target}s, allow Beacon to use the camera in Settings.`,
            [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Open Settings', onPress: () => Linking.openSettings().catch(() => undefined) },
            ],
            { cancelable: true },
          );
        }
        return;
      case 'unavailable':
        Alert.alert('The camera isn’t available', 'This device has no camera Beacon can use.', undefined, { cancelable: true });
        return;
      case 'cancelled':
        return;
    }
  };

  const open = () =>
    showSheet({
      title: `Add to your ${target}`,
      actions: [
        { key: 'photos', label: 'Choose photos', onPress: () => pickPhotos(attachments.remaining).then(add, () => undefined) },
        { key: 'camera', label: 'Take photo', onPress: camera },
        { key: 'files', label: 'Choose files', onPress: () => pickFiles().then(add, () => undefined) },
      ],
    });

  // Off with room left means the post has a poll.
  const hint =
    attachments.remaining === 0
      ? `A ${target} can have up to ${MEDIA_LIMITS.maxAttachments} photos and files`
      : !canAttach
        ? 'A post with a poll can’t have photos or files.'
        : 'Opens a list of places to add from';
  return (
    <ActionButton label="Add photos or files" accessibilityHint={hint} accessibilityState={{ disabled: off }} disabled={off} onPress={open}>
      <MediaIcon name="attach" color={off ? theme.colors.disabledContent : theme.colors.neutralContent} size={22} />
    </ActionButton>
  );
}
