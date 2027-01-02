import type {UserProfile} from '@beacon/core';
import {AlertDialog, Button, DialogTrigger} from '@react-spectrum/s2';
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {PAGE_HEADING_ID} from '../app/PageHeading';
import {errorMessage} from '../lib/errors';
import {problemOf} from '../lib/http';
import {profileQuery} from '../lib/people';
import {photosApi, showPhoto} from '../lib/photos';
import {toast, tryAgain} from '../lib/toast';

/**
 * Remove photo… on someone else's profile, for owners and admins (Canopus): for moderation, as an
 * offensive photo shouldn't wait for its owner. After asking, their initials show in its place
 * everywhere the app shows them; the server records it in the audit log. A photo that had already
 * gone (404) just refreshes the profile.
 */
export function RemovePersonPhoto({person}: {person: Pick<UserProfile, 'id' | 'displayName'>}) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => photosApi.removeTheirs(person.id),
    onSuccess: () => {
      showPhoto(queryClient, person.id, null);
      toast('positive', 'Photo removed');
      // The button goes with the photo: focus moves to the profile's heading, their name.
      requestAnimationFrame(() => document.getElementById(PAGE_HEADING_ID)?.focus());
    },
    onError: error => {
      if (problemOf(error)?.status === 404) {
        void queryClient.invalidateQueries({queryKey: profileQuery(person.id).queryKey});
        return;
      }
      toast(
        'negative',
        `${person.displayName}’s photo wasn’t removed. ${errorMessage(error)}`,
        tryAgain(error, () => remove.mutate())
      );
    }
  });
  return (
    <DialogTrigger>
      <Button variant="secondary" isPending={remove.isPending}>
        Remove photo…
      </Button>
      <AlertDialog
        title={`Remove ${person.displayName}’s photo?`}
        variant="destructive"
        primaryActionLabel="Remove photo"
        cancelLabel="Cancel"
        onPrimaryAction={() => remove.mutate()}>
        They can add a new one. This is recorded in the audit log.
      </AlertDialog>
    </DialogTrigger>
  );
}
