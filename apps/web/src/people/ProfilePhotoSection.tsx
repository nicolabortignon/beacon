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
import {deleteUpload, uploadFile} from '../lib/mediaApi';
import {
  PHOTO_DESCRIPTION,
  PHOTO_FILE_TYPES,
  photoFailure,
  photoFileRefusal,
  photoUploadRefusal,
  photosApi,
  showPhoto
} from '../lib/photos';
import {sessionQueryKey} from '../lib/session';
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

  const set = useMutation({
    mutationFn: async (file: File) => {
      setProgress(0);
      const upload = await uploadFile(file, setProgress).result;
      setProgress(null);
      // Taken back now, rather than by the clean-up a day later, whenever it doesn't become the
      // photo. The server deletes it itself when it does.
      const takeBack = () => void deleteUpload(upload.id).catch(() => undefined);
      const refusal = photoUploadRefusal(upload);
      if (refusal) {
        takeBack();
        throw new PhotoRefused(refusal);
      }
      try {
        return await photosApi.setMine(upload.id);
      } catch (error) {
        takeBack();
        throw error;
      }
    },
    onSuccess: saved => {
      show(saved);
      toast('positive', 'Photo updated');
    },
    onError: error => fail(error instanceof PhotoRefused ? error.message : photoFailure(error)),
    onSettled: () => setProgress(null)
  });

  const remove = useMutation({
    mutationFn: () => photosApi.removeMine(),
    onSuccess: saved => {
      show(saved);
      toast('positive', 'Photo removed');
      // Remove photo… is gone: focus moves to the way to add one again.
      requestAnimationFrame(() => choose.current?.focus());
    },
    onError: error => fail(`Your photo wasn’t removed. ${errorMessage(error)}`)
  });

  function onFile(file: File) {
    setFailure(null);
    const refusal = photoFileRefusal(file);
    if (refusal) {
      fail(refusal);
      return;
    }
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
                  <Button ref={choose} variant="secondary" isPending={set.isPending}>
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
              <Button variant="secondary" isPending={remove.isPending}>
                Remove photo…
              </Button>
              <AlertDialog
                title="Remove your photo?"
                variant="destructive"
                primaryActionLabel="Remove photo"
                cancelLabel="Cancel"
                onPrimaryAction={() => {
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

/** A file the page refused itself, with the words to say why. */
class PhotoRefused extends Error {}
