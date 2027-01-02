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
 * gone (404: they have none now) is said to have been, and the profile is loaded again.
 */
export function RemovePersonPhoto({person}: {person: Pick<UserProfile, 'id' | 'displayName'>}) {
  const queryClient = useQueryClient();

  /** Their initials in place of the photo, everywhere, with focus on their name. */
  function showGone() {
    showPhoto(queryClient, person.id, null);
    // The button goes with the photo: focus moves to the profile's heading, their name.
    requestAnimationFrame(() => document.getElementById(PAGE_HEADING_ID)?.focus());
  }

  const remove = useMutation({
    mutationFn: () => photosApi.removeTheirs(person.id),
    onSuccess: () => {
      showGone();
      toast('positive', 'Photo removed');
    },
    onError: error => {
      if (problemOf(error)?.status === 404) {
        showGone();
        void queryClient.invalidateQueries({queryKey: profileQuery(person.id).queryKey});
        // Not "Photo removed": someone else did it (the person, or another owner or admin), and the
        // audit log doesn't record a removal by this reader.
        toast('neutral', `${person.displayName}’s photo was already removed`);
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
