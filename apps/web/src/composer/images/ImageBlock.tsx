import {type Attachment, cleanImageAlt, MAX_IMAGE_ALT_LENGTH} from '@beacon/core';
import {useLexicalComposerContext} from '@lexical/react/LexicalComposerContext';
import {useLexicalNodeSelection} from '@lexical/react/useLexicalNodeSelection';
import {
  ActionButton,
  Button,
  ButtonGroup,
  Content,
  Dialog,
  DialogTrigger,
  Form,
  Heading,
  ProgressCircle,
  TextField,
  Tooltip,
  TooltipTrigger
} from '@react-spectrum/s2';
import AlertTriangleIcon from '@react-spectrum/s2/icons/AlertTriangle';
import DeleteIcon from '@react-spectrum/s2/icons/Delete';
import ImageIcon from '@react-spectrum/s2/icons/Image';
import {iconStyle, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {CLICK_COMMAND, COMMAND_PRIORITY_LOW, type NodeKey} from 'lexical';
import {type CSSProperties, type FormEvent, useEffect, useState} from 'react';
import {
  imageSizes,
  imageSrc,
  imageSrcSet,
  isLocalSource,
  MEDIA_MAX_WIDTH
} from '../../posts/media/media';
import {MediaImage} from '../../posts/media/MediaImage';
import {announce} from '../../ui/announce';
import {metaFont} from '../../ui/meta' with {type: 'macro'};
import type {DraftAttachment} from '../attachments/useDraftAttachments';
import {useComposerImages} from './context';
import {itemOf} from './placement';

// An image placed in a post's text, as the composer shows it.
//
// S2 gap (S2 1.9.0): S2 has no rich-text editor, and Lexical draws a decorator node in DOM of its
// own, so the block around the image is ours. Inside it, only S2 components: the image is
// MediaImage (as the post's image grid uses; S2 `Image` has no ThumbHash placeholder), the upload
// an S2 `ProgressCircle`, the buttons S2 `ActionButton`s (Remove with the `Delete` icon and a
// `Tooltip`), and the alt text an S2 `Dialog` in a `DialogTrigger`, with a `TextField` and a
// `ButtonGroup`.
// Tokens: `gray-100` behind the image, `default` radius, a `focus-ring` outline while selected;
// notes in Beacon's meta type (Geist Mono 12px), `negative` for a failed upload.
// Behaviour: the block is one stop in the text. Clicking the image, or reaching it with the arrow
// keys, selects it (a Lexical node selection, announced); Delete or Backspace then removes it, and
// Tab goes to its buttons (ComposerImages). Its buttons are out of the Tab order otherwise, so Tab
// through the composer doesn't stop twice at every image. Its group and its buttons are named by
// its alt text.
// Exit: an S2 rich-text editor, or an S2 image block for one.

/** The tallest an image shows in the composer: enough to recognise it, leaving room to write. */
const MAX_HEIGHT = 240;

const block = style({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'start',
  gap: 4,
  marginY: 4,
  // The text's font is the editor's; the block's notes set their own.
  userSelect: 'none'
});

const frame = style<{isSelected: boolean}>({
  position: 'relative',
  display: 'block',
  maxWidth: 'full',
  overflow: 'hidden',
  borderRadius: 'default',
  backgroundColor: 'gray-100',
  outlineStyle: {default: 'none', isSelected: 'solid'},
  outlineWidth: 2,
  outlineColor: 'focus-ring',
  outlineOffset: 2
});

/** The reader's own copy while it uploads, at its own shape. */
const localImage = style({
  display: 'block',
  width: 'auto',
  height: 'auto',
  maxWidth: 'full',
  maxHeight: MAX_HEIGHT
});

/** Where an image has nothing to show yet (a GIF before the server's still), or no longer. */
const emptyFrame = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 160,
  height: 120
});

const scrim = style({
  position: 'absolute',
  inset: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  backgroundColor: 'transparent-white-700'
});

const controls = style({display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4});

const note = style({...metaFont(), color: 'gray-700', margin: 0});

const failure = style({...metaFont(), color: 'negative', margin: 0, overflowWrap: 'anywhere'});

const MAX_ALT = MAX_IMAGE_ALT_LENGTH.toLocaleString('en-GB');

/** What a node shows, from the attachments around it. */
type Shown =
  /** One of the post's attachments, being written. */
  | {kind: 'draft'; item: DraftAttachment}
  /** An unsent post's attachment, or an image whose attachment isn't known here. */
  | {kind: 'fixed'; attachment: Attachment | null}
  /** Its attachment has been taken out of the post (an image brought back by undo). */
  | {kind: 'gone'}
  /** The same image is placed earlier in the text (a copy pasted). */
  | {kind: 'again'};

export function ImageBlock({
  nodeKey,
  draftKey,
  attachmentId,
  alt
}: {
  nodeKey: NodeKey;
  draftKey: string | null;
  attachmentId: string | null;
  alt: string;
}) {
  const [editor] = useLexicalComposerContext();
  const images = useComposerImages();
  const [isSelected, setSelected, clearSelection] = useLexicalNodeSelection(nodeKey);
  const media = images?.media ?? null;
  const ref = {draftKey, attachmentId};

  let shown: Shown;
  if (media) {
    const item = itemOf(media.attachments.items, ref);
    shown = !item
      ? {kind: 'gone'}
      : images?.placements.get(nodeKey) === item.key
        ? {kind: 'draft', item}
        : {kind: 'again'};
  } else {
    const attachment =
      images?.attachments?.find(candidate => candidate.id === attachmentId) ?? null;
    shown = {kind: 'fixed', attachment};
  }

  // Clicking the image selects it, as the arrow keys do.
  useEffect(
    () =>
      editor.registerCommand(
        CLICK_COMMAND,
        event => {
          const target = event.target;
          const element = editor.getElementByKey(nodeKey);
          if (!(target instanceof Element) || !element?.contains(target)) return false;
          if (target.closest('button')) return false;
          if (!event.shiftKey) clearSelection();
          setSelected(true);
          return true;
        },
        COMMAND_PRIORITY_LOW
      ),
    [editor, nodeKey, clearSelection, setSelected]
  );

  // The text's focus stays in the editor while an image is selected: screen readers hear which.
  useEffect(() => {
    if (isSelected) announce(alt ? `Image selected: ${alt}` : 'Image selected, without alt text');
    // Only when it becomes selected.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSelected]);

  const remove = () => images?.removeImage(nodeKey, 'backward');
  const canDescribe = shown.kind === 'draft' || shown.kind === 'fixed';
  const item = shown.kind === 'draft' ? shown.item : null;
  // Tab from the selected image reaches its buttons, and Tab goes on from one to the next.
  const [hasFocus, setFocus] = useState(false);
  const excludeFromTabOrder = !isSelected && !hasFocus;

  return (
    <div
      role="group"
      aria-label={alt ? `Image: ${alt}` : 'Image without alt text'}
      className={block}
      onFocus={() => setFocus(true)}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocus(false);
      }}>
      <div className={frame({isSelected})} style={frameSize(shown)}>
        <Picture shown={shown} />
        {item?.status === 'uploading' && (
          <span className={scrim}>
            <ProgressCircle
              aria-label={`Uploading ${item.name}`}
              value={Math.round(item.progress * 100)}
            />
          </span>
        )}
        {item?.status === 'failed' && (
          <span className={scrim}>
            <AlertTriangleIcon
              aria-hidden="true"
              styles={iconStyle({size: 'L', color: 'negative'})}
            />
          </span>
        )}
      </div>
      {item?.status === 'failed' && <p className={failure}>{item.error}</p>}
      {shown.kind === 'gone' && (
        <p className={note}>This image was removed from the post, so it won’t be posted here.</p>
      )}
      {shown.kind === 'again' && (
        <p className={note}>This image is already in the post, so it won’t be posted twice.</p>
      )}
      <div className={controls}>
        {canDescribe && (
          <AltTextButton
            alt={alt}
            excludeFromTabOrder={excludeFromTabOrder}
            onSave={next => images?.setAlt(nodeKey, next)}
          />
        )}
        {item?.status === 'failed' && item.canRetry && (
          <ActionButton
            isQuiet
            size="S"
            aria-label={`Try again to upload ${item.name}`}
            excludeFromTabOrder={excludeFromTabOrder}
            onPress={() => media?.attachments.retry(item.key)}>
            Try again
          </ActionButton>
        )}
        {images && (
          <TooltipTrigger>
            <ActionButton
              isQuiet
              size="S"
              aria-label={alt ? `Remove image: ${alt}` : 'Remove image'}
              excludeFromTabOrder={excludeFromTabOrder}
              onPress={remove}>
              <DeleteIcon />
            </ActionButton>
            <Tooltip>Remove image</Tooltip>
          </TooltipTrigger>
        )}
      </div>
    </div>
  );
}

/** The frame's size: an uploaded image's own shape, no taller than MAX_HEIGHT. */
function frameSize(shown: Shown): CSSProperties | undefined {
  const attachment = attachmentOf(shown);
  if (!attachment?.width || !attachment.height) return undefined;
  const {width, height} = attachment;
  return {
    aspectRatio: `${width} / ${height}`,
    width: `min(100%, ${Math.round((MAX_HEIGHT * width) / height)}px)`
  };
}

function attachmentOf(shown: Shown): Attachment | null {
  if (shown.kind === 'draft') {
    return shown.item.kind === 'image' && shown.item.status === 'uploaded'
      ? shown.item.attachment
      : null;
  }
  return shown.kind === 'fixed' ? shown.attachment : null;
}

/** The image: the server's once it has it, the reader's own copy until then. */
function Picture({shown}: {shown: Shown}) {
  const attachment = attachmentOf(shown);
  if (attachment?.width && attachment.height) {
    const ratio = attachment.width / attachment.height;
    return (
      <MediaImage
        src={imageSrc(attachment, 'large')}
        srcSet={imageSrcSet(attachment)}
        sizes={imageSizes(Math.min(MAX_HEIGHT * ratio, MEDIA_MAX_WIDTH), 1)}
        alt=""
        placeholder={attachment.placeholder}
      />
    );
  }
  const local = shown.kind === 'draft' ? shown.item.previewUrl : null;
  if (local && isLocalSource(local)) {
    return <img src={local} alt="" className={localImage} draggable={false} />;
  }
  return (
    <span className={emptyFrame}>
      <ImageIcon aria-hidden="true" styles={iconStyle({size: 'XL', color: 'neutral'})} />
    </span>
  );
}

/**
 * "Add alt text" (or "Edit alt text", named with the alt text), and its dialog: what the image
 * shows, for people who can't see it, on one line and up to MAX_IMAGE_ALT_LENGTH characters (the
 * server's limit). It starts from the image's alt text each time it opens. (The draft lives here,
 * outside the dialog: S2's Dialog renders its content once for each of its slots.)
 */
function AltTextButton({
  alt,
  excludeFromTabOrder,
  onSave
}: {
  alt: string;
  excludeFromTabOrder: boolean;
  onSave: (alt: string) => void;
}) {
  const [isOpen, setOpen] = useState(false);
  const [draft, setDraft] = useState(alt);
  const clean = cleanImageAlt(draft);
  const tooLong = [...clean].length > MAX_IMAGE_ALT_LENGTH;
  const save = () => {
    if (tooLong) return;
    onSave(clean);
    setOpen(false);
  };
  return (
    <DialogTrigger
      isOpen={isOpen}
      onOpenChange={open => {
        if (open) setDraft(alt);
        setOpen(open);
      }}>
      <ActionButton
        isQuiet
        size="S"
        aria-label={alt ? `Edit alt text: ${alt}` : undefined}
        excludeFromTabOrder={excludeFromTabOrder}>
        {alt ? 'Edit alt text' : 'Add alt text'}
      </ActionButton>
      <Dialog size="M">
        {({close}) => (
          <>
            <Heading slot="title">Alt text</Heading>
            <Content>
              <Form
                validationBehavior="aria"
                onSubmit={(event: FormEvent<HTMLFormElement>) => {
                  event.preventDefault();
                  save();
                }}>
                <TextField
                  label="Describe the image for people who can’t see it"
                  description={`Up to ${MAX_ALT} characters.`}
                  autoFocus
                  value={draft}
                  onChange={setDraft}
                  isInvalid={tooLong}
                  errorMessage={`Alt text can be up to ${MAX_ALT} characters.`}
                />
              </Form>
            </Content>
            <ButtonGroup>
              <Button variant="secondary" onPress={close}>
                Cancel
              </Button>
              <Button variant="accent" isDisabled={tooLong} onPress={save}>
                Save
              </Button>
            </ButtonGroup>
          </>
        )}
      </Dialog>
    </DialogTrigger>
  );
}
