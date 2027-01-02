import {type OrgLogo, type SetupStatus, isLogoLargeEnough} from '@beacon/core';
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
  ProgressBar,
  Provider
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useRef, useState} from 'react';
import {deleteUpload, uploadFile} from '../lib/mediaApi';
import {
  CHOOSE_AN_IMAGE,
  LOGO_FILE_TYPES,
  TOO_SMALL,
  isLogoFileType,
  logoFailure,
  organisationAdminApi,
  withOrganisation
} from '../lib/organisationAdmin';
import {setupQueryKey} from '../lib/session';
import {toast, tryAgain} from '../lib/toast';
import {metaFont} from '../ui/meta' with {type: 'macro'};

// As wide as the page's form column (Admin › Organisation is a form page): the two previews, a
// 192px and a 96px square each, sit one above the other in it.
const section = style({display: 'flex', flexDirection: 'column', gap: 16});
const heading = style({font: 'title-lg', color: 'heading', margin: 0});
const dropZone = style({width: 'full'});
const previews = style({display: 'flex', flexWrap: 'wrap', gap: 16});
const preview = style({
  display: 'flex',
  alignItems: 'end',
  gap: 24,
  padding: 24,
  borderRadius: 'lg',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-300'
});
const themeName = style({font: 'title-sm', color: 'heading', margin: 0});
const square = style({display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8});
const size = style({...metaFont(), color: 'gray-700'});
const wordmark = style({font: 'title-lg', color: 'heading'});
const quiet = style({font: 'body', color: 'gray-700', margin: 0});
// The squares at their own pixel sizes, as they're stored.
const small = style({width: 96, height: 96});
const large = style({width: 192, height: 192});

/**
 * The organisation's logo: a drop zone (with a Choose image button, the keyboard's way in) that
 * uploads an image and makes it the logo, previews of both squares on a light and a dark
 * background, and Remove logo, after asking.
 */
export function LogoSection({logo}: {logo: OrgLogo | null}) {
  const queryClient = useQueryClient();
  const [progress, setProgress] = useState<number | null>(null);
  const [failure, setFailure] = useState<{id: number; message: string} | null>(null);
  // S2's focusable ref, for moving focus to Choose image once Remove logo… is gone.
  const choose = useRef<{focus(): void; UNSAFE_getDOMNode(): HTMLButtonElement | null}>(null);

  function fail(message: string) {
    setFailure(previous => ({id: (previous?.id ?? 0) + 1, message}));
  }

  function show(status: (current: SetupStatus | undefined) => SetupStatus) {
    queryClient.setQueryData<SetupStatus>(setupQueryKey, status);
  }

  const set = useMutation({
    mutationFn: async (file: File) => {
      setProgress(0);
      const upload = await uploadFile(file, setProgress).result;
      setProgress(null);
      const refusal =
        upload.kind !== 'image'
          ? CHOOSE_AN_IMAGE
          : !isLogoLargeEnough(upload.width, upload.height)
            ? TOO_SMALL
            : null;
      if (refusal) {
        // Taken back now, rather than by the clean-up a day later.
        void deleteUpload(upload.id).catch(() => undefined);
        throw new LogoRefused(refusal);
      }
      return organisationAdminApi.setLogo(upload.id);
    },
    onSuccess: organisation => {
      show(status => withOrganisation(status, organisation));
      toast('positive', 'Logo updated');
    },
    onError: error => fail(error instanceof LogoRefused ? error.message : logoFailure(error)),
    onSettled: () => setProgress(null)
  });

  const remove = useMutation({
    mutationFn: () => organisationAdminApi.removeLogo(),
    onSuccess: organisation => {
      show(status => withOrganisation(status, organisation));
      toast('positive', 'Logo removed');
      // Remove logo… is gone: focus moves to the way to add one again.
      requestAnimationFrame(() => choose.current?.focus());
    },
    onError: error =>
      toast(
        'negative',
        `The logo wasn’t removed. ${logoFailure(error)}`,
        tryAgain(error, () => remove.mutate())
      )
  });

  function onFile(file: File) {
    setFailure(null);
    if (!isLogoFileType(file.type)) {
      fail(CHOOSE_AN_IMAGE);
      return;
    }
    set.mutate(file);
  }

  return (
    <section className={section} aria-labelledby="organisation-logo">
      <h2 id="organisation-logo" className={heading}>
        Logo
      </h2>
      {failure && (
        <InlineAlert key={failure.id} variant="negative" autoFocus>
          <Content>{failure.message}</Content>
        </InlineAlert>
      )}
      <DropZone
        size="M"
        styles={dropZone}
        isFilled={logo !== null}
        replaceMessage="Drop an image to replace the logo"
        aria-label="Drop an image to use as the logo"
        onDrop={async event => {
          const item = event.items.find(item => item.kind === 'file');
          if (item?.kind === 'file') onFile(await item.getFile());
        }}>
        <IllustratedMessage>
          <Heading>Drag and drop your logo</Heading>
          <Content>
            Or choose one: PNG, JPEG, GIF or WebP, at least 96 pixels on its longest side. A square
            or wide logo on a transparent background works best.
          </Content>
          <ButtonGroup>
            <FileTrigger
              acceptedFileTypes={[...LOGO_FILE_TYPES]}
              onSelect={files => {
                const file = files?.[0];
                if (file) onFile(file);
              }}>
              {/* Secondary, as a profile photo's is: Save, above, is the page's one accent. */}
              <Button ref={choose} variant="secondary" isPending={set.isPending}>
                Choose image
              </Button>
            </FileTrigger>
          </ButtonGroup>
        </IllustratedMessage>
      </DropZone>
      {progress !== null && (
        <ProgressBar label="Uploading the logo" value={Math.round(progress * 100)} />
      )}
      {logo === null && <p className={quiet}>No logo yet: Beacon’s wordmark shows instead.</p>}
      <div className={previews}>
        {(['light', 'dark'] as const).map(scheme => (
          <Provider key={scheme} colorScheme={scheme} background="base">
            <div
              role="group"
              aria-label={scheme === 'light' ? 'Light theme' : 'Dark theme'}
              className={preview}>
              <p className={themeName}>{scheme === 'light' ? 'Light' : 'Dark'}</p>
              {logo ? (
                <>
                  <div className={square}>
                    <img className={small} src={logo.small} alt="Logo, 96 pixels" />
                    <span className={size}>96 × 96</span>
                  </div>
                  <div className={square}>
                    <img className={large} src={logo.large} alt="Logo, 192 pixels" />
                    <span className={size}>192 × 192</span>
                  </div>
                </>
              ) : (
                <span className={wordmark}>Beacon</span>
              )}
            </div>
          </Provider>
        ))}
      </div>
      {logo && (
        <div>
          <DialogTrigger>
            <Button variant="secondary">Remove logo…</Button>
            <AlertDialog
              title="Remove the logo?"
              variant="destructive"
              primaryActionLabel="Remove logo"
              cancelLabel="Cancel"
              onPrimaryAction={() => remove.mutate()}>
              Beacon’s wordmark shows in its place, in the header and on the sign-in screen. You
              can add a logo again at any time.
            </AlertDialog>
          </DialogTrigger>
        </div>
      )}
    </section>
  );
}

/** A file the page refused itself, with the words to say why. */
class LogoRefused extends Error {}
