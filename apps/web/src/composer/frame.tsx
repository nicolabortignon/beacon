import type {GroupRef} from '@beacon/core';
import {Button} from '@react-spectrum/s2';
import {iconStyle, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {ReactNode} from 'react';
import {audienceOf, PrivacyIcon} from '../groups/privacy';

// The composer's frame, shared by the editor (Composer.tsx, which loads with Lexical) and the
// stand-in that takes its place until then (index.tsx). Nothing here may import Lexical.

const IS_MAC =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** "⌘B" on a Mac, "Ctrl+B" elsewhere. */
export function shortcut(key: string): string {
  return IS_MAC ? `⌘${key}` : `Ctrl+${key}`;
}

export const frame = style({
  display: 'flex',
  flexDirection: 'column',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-300',
  borderRadius: 'lg',
  backgroundColor: 'layer-2'
});

export const toolbar = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 2,
  padding: 4,
  borderBottomWidth: 1,
  borderTopWidth: 0,
  borderStartWidth: 0,
  borderEndWidth: 0,
  borderStyle: 'solid',
  borderColor: 'gray-200'
});

export const editorArea = style({
  position: 'relative',
  borderRadius: 'default',
  margin: 2,
  outlineStyle: {default: 'none', ':focus-within': 'solid'},
  outlineWidth: 2,
  outlineColor: 'focus-ring'
});

export const editable = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  minHeight: 96,
  maxHeight: 480,
  overflow: 'auto',
  padding: 12,
  outlineStyle: 'none',
  font: 'body',
  color: 'body',
  overflowWrap: 'anywhere'
});

export const placeholder = style({
  position: 'absolute',
  top: 12,
  insetStart: 12,
  font: 'body',
  color: 'gray-600',
  pointerEvents: 'none',
  userSelect: 'none'
});

export const footer = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  paddingX: 12,
  paddingY: 8
});

const audience = style({
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  font: 'ui',
  color: 'gray-700'
});

// Keyboard shortcuts mean nothing on a touch screen, where they'd only take room from Post.
export const hint = style({
  display: {default: 'inline', touch: 'none'},
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: 'gray-700'
});

// What goes with Post wraps onto a second line rather than pushing Post out of the frame.
const footerActions = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'end',
  gap: 12,
  minWidth: 0,
  marginStart: 'auto'
});

/**
 * The foot of a new post's frame: who will see the post, anything to add to it (`actions`, such as
 * attaching files), the shortcut, and Post, which is pending while the post waits to go.
 */
export function NewPostFooter({
  group,
  orgName,
  audienceId,
  hintId,
  isPostDisabled,
  isPostPending = false,
  actions,
  onPost
}: {
  group: GroupRef | null;
  orgName: string | null | undefined;
  audienceId: string;
  hintId: string;
  isPostDisabled: boolean;
  isPostPending?: boolean;
  actions?: ReactNode;
  onPost: () => void;
}) {
  return (
    <div className={footer}>
      <span id={audienceId} className={audience}>
        {group && (
          <PrivacyIcon privacy={group.privacy} styles={iconStyle({size: 'S', color: 'neutral'})} />
        )}
        {group ? audienceOf(group, orgName) : 'Choose a group to see who can read your post.'}
      </span>
      <div className={footerActions}>
        {actions}
        <span id={hintId} className={hint}>{`${shortcut('Enter')} to post`}</span>
        <Button
          variant="accent"
          isDisabled={isPostDisabled}
          isPending={isPostPending}
          onPress={onPost}>
          Post
        </Button>
      </div>
    </div>
  );
}
