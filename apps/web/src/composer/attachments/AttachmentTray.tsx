import {MEDIA_LIMITS} from '@beacon/core';
import {
  ActionButton,
  Button,
  ButtonGroup,
  Content,
  Dialog,
  DialogContainer,
  Form,
  Heading,
  ProgressCircle,
  TextField
} from '@react-spectrum/s2';
import AlertTriangleIcon from '@react-spectrum/s2/icons/AlertTriangle';
import CloseIcon from '@react-spectrum/s2/icons/Close';
import {focusRing, iconStyle, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {type FormEvent, useEffect, useRef, useState} from 'react';
import {Button as AriaButton} from 'react-aria-components';
import {FileKindIcon} from '../../posts/media/FileList';
import {formatFileSize, isLocalSource} from '../../posts/media/media';
import {metaFont} from '../../ui/meta' with {type: 'macro'};
import {cleanAltText, type DraftAttachment, type DraftAttachments} from './useDraftAttachments';

const tray = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  paddingX: 12,
  paddingBottom: 8
});

const list = style({
  display: 'flex',
  flexWrap: 'wrap',
  gap: 12,
  margin: 0,
  padding: 0,
  listStyleType: 'none'
});

const tile = style({display: 'flex', flexDirection: 'column', gap: 4, width: 136});

const preview = style({
  position: 'relative',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 136,
  height: 100,
  overflow: 'hidden',
  borderRadius: 'default',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-200',
  backgroundColor: 'gray-100'
});

const previewImage = style({display: 'block', width: 'full', height: 'full', objectFit: 'cover'});

const scrim = style({
  position: 'absolute',
  inset: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  backgroundColor: 'transparent-white-700'
});

const corner = style({position: 'absolute', top: 4, insetEnd: 4});

const small = style({
  ...metaFont(),
  color: 'gray-700',
  margin: 0
});

const tileName = style({
  ...metaFont(),
  color: 'gray-900',
  truncate: true
});

const failure = style({
  ...metaFont(),
  color: 'negative',
  margin: 0,
  overflowWrap: 'anywhere'
});

const textButton = style({
  ...focusRing(),
  alignSelf: 'start',
  display: 'inline-flex',
  alignItems: 'center',
  // A target of at least 24 pixels (WCAG 2.5.8).
  minHeight: 24,
  padding: 0,
  borderStyle: 'none',
  borderRadius: 'sm',
  backgroundColor: 'transparent',
  ...metaFont(),
  color: {default: 'gray-800', isHovered: 'gray-900'},
  textDecoration: 'underline',
  cursor: 'default'
});

const dialogBody = style({display: 'flex', flexDirection: 'column', gap: 16});

const dialogPreview = style({
  display: 'block',
  maxWidth: 'full',
  maxHeight: 200,
  objectFit: 'contain',
  borderRadius: 'default',
  alignSelf: 'start'
});

function percent(fraction: number): number {
  return Math.round(fraction * 100);
}

const MAX_DESCRIPTION = MEDIA_LIMITS.altTextMaxLength.toLocaleString('en-GB');

/**
 * The files being attached, as tiles: a preview (the image, or an icon for the kind of file), a
 * progress ring while uploading with Cancel, then Remove; why an upload failed, with Try again
 * when that could help; and "Add description" for images. With more than one, each control names
 * its file's place ("Remove image.png, 2 of 3"), as files can share a name. When a button goes
 * (Remove, Cancel, Try again), focus moves to the item's own button, or the next one (or
 * `onEmptied` when none is left). Images placed in the text (`placed`) show there instead, but
 * count towards the limit. A post's, or a chat message's (`what`).
 */
export function AttachmentTray({
  attachments,
  placed,
  limitNoteId,
  onEmptied,
  what = 'post'
}: {
  attachments: DraftAttachments;
  /** The keys of the items placed in the text, which the tray leaves out. */
  placed?: ReadonlySet<string>;
  /** The ID for what's said when no more files can be added, which the attach button cites. */
  limitNoteId: string;
  /** Where focus goes when the last item has been taken out. */
  onEmptied: () => void;
  /** What the files go on, for the words once it's full ("the most a message can have"). */
  what?: 'post' | 'message';
}) {
  const {notice} = attachments;
  const all = attachments.items;
  const items = placed?.size ? all.filter(item => !placed.has(item.key)) : all;
  const [describing, setDescribing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const corners = useRef(new Map<string, {focus(): void}>());
  // After an item goes: the index of the item to focus next.
  const [refocusAt, setRefocusAt] = useState<number | null>(null);

  useEffect(() => {
    if (refocusAt === null) return;
    setRefocusAt(null);
    const next = items[Math.min(refocusAt, items.length - 1)];
    if (next) corners.current.get(next.key)?.focus();
    else onEmptied();
  }, [refocusAt, items, onEmptied]);

  const isFull = all.length >= attachments.limit;
  if (items.length === 0 && !notice && !isFull) return null;
  const placeOf = (index: number) => (items.length > 1 ? `, ${index + 1} of ${items.length}` : '');

  const takeOut = (item: DraftAttachment, index: number) => {
    if (item.status === 'uploading') attachments.cancel(item.key);
    else attachments.remove(item.key);
    setRefocusAt(index);
  };

  const limitNote =
    notice ??
    (isFull ? `You’ve attached ${attachments.limit} files, the most a ${what} can have.` : null);
  const describedItem = items.find(item => item.key === describing) ?? null;
  const tooLong = [...cleanAltText(draft).trim()].length > MEDIA_LIMITS.altTextMaxLength;

  function saveDescription(close: () => void) {
    if (!describedItem || tooLong) return;
    attachments.setAltText(describedItem.key, draft);
    close();
  }

  return (
    <div className={tray}>
      {items.length > 0 && (
        <ul aria-label="Attachments" className={list}>
          {items.map((item, index) => {
            const name = `${item.name}${placeOf(index)}`;
            return (
              <li key={item.key} className={tile}>
                <div className={preview}>
                  {item.kind === 'image' && item.previewUrl && isLocalSource(item.previewUrl) ? (
                    <img src={item.previewUrl} alt="" className={previewImage} draggable={false} />
                  ) : (
                    <FileKindIcon
                      file={{contentType: item.attachment?.contentType ?? '', name: item.name}}
                    />
                  )}
                  {item.status === 'uploading' && (
                    <span className={scrim}>
                      <ProgressCircle
                        aria-label={`Uploading ${name}`}
                        value={percent(item.progress)}
                      />
                    </span>
                  )}
                  {item.status === 'failed' && (
                    <span className={scrim}>
                      <AlertTriangleIcon
                        aria-hidden="true"
                        styles={iconStyle({size: 'L', color: 'negative'})}
                      />
                    </span>
                  )}
                  <span className={corner}>
                    <ActionButton
                      ref={button => {
                        if (button) corners.current.set(item.key, button);
                        else corners.current.delete(item.key);
                      }}
                      size="S"
                      aria-label={
                        item.status === 'uploading' ? `Cancel upload of ${name}` : `Remove ${name}`
                      }
                      onPress={() => takeOut(item, index)}>
                      <CloseIcon />
                    </ActionButton>
                  </span>
                </div>
                <span className={tileName} title={item.name}>
                  {item.name}
                </span>
                {item.status === 'uploading' && (
                  <span className={small}>{`Uploading… ${percent(item.progress)}%`}</span>
                )}
                {item.status === 'uploaded' && (
                  <span className={small}>{formatFileSize(item.size)}</span>
                )}
                {item.status === 'failed' && <p className={failure}>{item.error}</p>}
                {item.status === 'failed' && item.canRetry && (
                  <AriaButton
                    aria-label={`Try again to upload ${name}`}
                    className={renderProps => textButton(renderProps)}
                    onPress={() => {
                      attachments.retry(item.key);
                      // This button goes: focus moves to the item's own (now Cancel).
                      setRefocusAt(index);
                    }}>
                    Try again
                  </AriaButton>
                )}
                {item.kind === 'image' && item.status !== 'failed' && (
                  <AriaButton
                    aria-label={
                      item.altText.trim()
                        ? `Edit description of ${name}`
                        : `Add description to ${name}`
                    }
                    className={renderProps => textButton(renderProps)}
                    onPress={() => {
                      setDraft(item.altText);
                      setDescribing(item.key);
                    }}>
                    {item.altText.trim() ? 'Edit description' : 'Add description'}
                  </AriaButton>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {limitNote && (
        <p id={limitNoteId} className={small}>
          {limitNote}
        </p>
      )}
      <DialogContainer onDismiss={() => setDescribing(null)}>
        {describedItem && (
          <Dialog size="M">
            {({close}) => (
              <>
                <Heading slot="title">Describe this image</Heading>
                <Content>
                  <div className={dialogBody}>
                    {describedItem.previewUrl && isLocalSource(describedItem.previewUrl) && (
                      <img src={describedItem.previewUrl} alt="" className={dialogPreview} />
                    )}
                    <Form
                      validationBehavior="aria"
                      onSubmit={(event: FormEvent<HTMLFormElement>) => {
                        event.preventDefault();
                        saveDescription(close);
                      }}>
                      <TextField
                        label="Description"
                        description={
                          'Say what the image shows, for people who can’t see it. ' +
                          `Up to ${MAX_DESCRIPTION} characters.`
                        }
                        autoFocus
                        value={draft}
                        onChange={setDraft}
                        isInvalid={tooLong}
                        errorMessage={`Descriptions can be up to ${MAX_DESCRIPTION} characters.`}
                      />
                    </Form>
                  </div>
                </Content>
                <ButtonGroup>
                  <Button variant="secondary" onPress={close}>
                    Cancel
                  </Button>
                  <Button
                    variant="accent"
                    isDisabled={tooLong}
                    onPress={() => saveDescription(close)}>
                    Save
                  </Button>
                </ButtonGroup>
              </>
            )}
          </Dialog>
        )}
      </DialogContainer>
    </div>
  );
}
