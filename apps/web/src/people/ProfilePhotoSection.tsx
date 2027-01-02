import type {SessionResponse, User} from '@beacon/core';
import {
  AlertDialog,
  Button,
  ButtonGroup,
  Content,
  DialogTrigger,
  DropZone,
  FileTrigger,
  Heading,
  IllustratedMessage,
  InlineAlert,
  ProgressBar
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useRef, useState} from 'react';
import {PageSection} from '../app/PageLayout';
import {errorMessage} from '../lib/errors';
import {isClientError} from '../lib/http';
import {deleteUpload, uploadFile} from '../lib/mediaApi';
import {
  PHOTO_DESCRIPTION,
  PHOTO_FILE_TYPES,
  PHOTO_MAY_NOT_HAVE_CHANGED,
  photoFailure,
  photoFileRefusal,
  photoUploadRefusal,
  photosApi,
  showPhoto
} from '../lib/photos';
import {sessionQuery, sessionQueryKey} from '../lib/session';
import {toast} from '../lib/toast';
import {PersonAvatar} from '../ui/PersonAvatar';

const section = style({maxWidth: 560});
const photoRow = style({display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 24});
// Beside the photo while there's room for its button and heading, under it when there isn't.
const dropZone = style({flexGrow: 1, minWidth: 240});

/**
 * Edit profile's Profile photo (Canopus): your photo (or initials) at its profile size, a drop zone
 * with Upload photo (Change photo once you have one, the keyboard's way in), and Remove photo,
 * after asking. A new photo, or none, shows at once wherever the app shows you.
 */
export function ProfilePhotoSection({user}: {user: User}) {
  const queryClient = useQueryClient();
  const hasPhoto = user.photo !== null;
  const [progress, setProgress] = useState<number | null>(null);
  const [failure, setFailure] = useState<{id: number; message: string} | null>(null);
  // S2's focusable ref, for moving focus to Upload photo once Remove photo… is gone.
  const choose = useRef<{focus(): void; UNSAFE_getDOMNode(): HTMLButtonElement | null}>(null);
  // One change at a time: while a photo goes up or is removed, another file (chosen, dropped or
  // pasted) and Remove photo… wait. Each `mutate` starts a mutation of its own, so a second one
  // would race the first: the slower could win though it wasn't the last choice, and a removal
  // during an upload would be undone by it. Set at once: `isPending` follows a render later.
  const working = useRef(false);

  function fail(message: string) {
    setFailure(previous => ({id: (previous?.id ?? 0) + 1, message}));
  }

  /** You, as the server now has you: in the session, and your photo everywhere. */
  function show(saved: User) {
    queryClient.setQueryData<SessionResponse>(sessionQueryKey, session =>
      session ? {...session, user: saved} : session
    );
    showPhoto(queryClient, saved.id, saved.photo);
  }

  /** After an answer that doesn't say whether your photo changed: you, as the server has you. */
  async function recheck() {
    try {
      const session = await queryClient.fetchQuery({...sessionQuery, staleTime: 0});
      showPhoto(queryClient, session.user.id, session.user.photo);
    } catch {
      // Still no answer: the page shows what it did, and the alert says it may be out of date.
    }
  }

  const set = useMutation({
    mutationFn: async (file: File) => {
      setProgress(0);
      const upload = await uploadFile(file, setProgress).result;
      setProgress(null);
      // Taken back now, rather than by the clean-up a day later, when it certainly won't become
      // the photo. The server deletes it itself when it does.
      const takeBack = () => void deleteUpload(upload.id).catch(() => undefined);
      const refusal = photoUploadRefusal(upload);
      if (refusal) {
        takeBack();
        throw new PhotoNotSet(refusal);
      }
      try {
        return await photosApi.setMine(upload.id);
      } catch (error) {
        // Only the server's refusal (a 4xx) says it isn't the photo. Without an answer, or after a
        // server error (a proxy that stopped waiting for the media worker), it may be: the upload
        // is left to the server's clean-up, which deletes the ones nothing uses, and the page asks
        // again who you are, to show the photo you have.
        if (isClientError(error)) {
          takeBack();
          throw error;
        }
        void recheck();
        throw new PhotoNotSet(`${PHOTO_MAY_NOT_HAVE_CHANGED} ${photoFailure(error)}`);
      }
    },
    onSuccess: saved => {
      show(saved);
      toast('positive', 'Photo updated');
    },
    onError: error => fail(error instanceof PhotoNotSet ? error.message : photoFailure(error)),
    onSettled: () => {
      working.current = false;
      setProgress(null);
    }
  });

  const remove = useMutation({
    mutationFn: () => photosApi.removeMine(),
    onSuccess: saved => {
      show(saved);
      toast('positive', 'Photo removed');
      // Remove photo… is gone: focus moves to the way to add one again.
      requestAnimationFrame(() => choose.current?.focus());
    },
    onError: error => fail(`Your photo wasn’t removed. ${errorMessage(error)}`),
    onSettled: () => {
      working.current = false;
    }
  });
  const busy = set.isPending || remove.isPending;

  function onFile(file: File) {
    if (working.current) return;
    setFailure(null);
    const refusal = photoFileRefusal(file);
    if (refusal) {
      fail(refusal);
      return;
    }
    working.current = true;
    set.mutate(file);
  }

  return (
    <div className={section}>
      <PageSection heading="Profile photo" description={PHOTO_DESCRIPTION}>
        {failure && (
          <InlineAlert key={failure.id} variant="negative" autoFocus>
            <Content>{failure.message}</Content>
          </InlineAlert>
        )}
        <div className={photoRow}>
          <PersonAvatar name={user.displayName} id={user.id} photo={user.photo} size="L" />
          <DropZone
            size="S"
            styles={dropZone}
            isFilled={hasPhoto}
            replaceMessage="Drop a photo to replace yours"
            aria-label="Drop a photo to use as your profile photo"
            // S2's DropZone has no isDisabled: while busy, a drag shows it can't be dropped, and a
            // drop or paste that comes anyway is ignored by onFile.
            getDropOperation={busy ? () => 'cancel' : undefined}
            onDrop={async event => {
              const item = event.items.find(item => item.kind === 'file');
              if (item?.kind === 'file') onFile(await item.getFile());
            }}>
            <IllustratedMessage>
              <Heading>Drag and drop your photo</Heading>
              <ButtonGroup>
                <FileTrigger
                  acceptedFileTypes={[...PHOTO_FILE_TYPES]}
                  onSelect={files => {
                    const file = files?.[0];
                    if (file) onFile(file);
                  }}>
                  <Button
                    ref={choose}
                    variant="secondary"
                    isPending={set.isPending}
                    isDisabled={remove.isPending}>
                    {hasPhoto ? 'Change photo' : 'Upload photo'}
                  </Button>
                </FileTrigger>
              </ButtonGroup>
            </IllustratedMessage>
          </DropZone>
        </div>
        {progress !== null && (
          <ProgressBar label="Uploading your photo" value={Math.round(progress * 100)} />
        )}
        {hasPhoto && (
          <div>
            <DialogTrigger>
              <Button
                variant="secondary"
                isPending={remove.isPending}
                isDisabled={set.isPending}>
                Remove photo…
              </Button>
              <AlertDialog
                title="Remove your photo?"
                variant="destructive"
                primaryActionLabel="Remove photo"
                cancelLabel="Cancel"
                onPrimaryAction={() => {
                  if (working.current) return;
                  working.current = true;
                  setFailure(null);
                  remove.mutate();
                }}>
                Your initials show instead.
              </AlertDialog>
            </DialogTrigger>
          </div>
        )}
      </PageSection>
    </div>
  );
}

/** Why the photo wasn't set (or may not have been), already in the page's words. */
class PhotoNotSet extends Error {}
