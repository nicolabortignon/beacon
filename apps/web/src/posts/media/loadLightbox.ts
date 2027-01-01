// The lightbox loads in its own chunk when someone first reaches for an image, so feeds don't
// carry it. A chunk that can't be fetched (offline, or a release has replaced the one this page
// knew) isn't remembered as failed: the next try fetches it again. (React.lazy would keep the
// failure, and throw it to the page.)

type LightboxModule = typeof import('./Lightbox');

/** How the chunk is fetched. Tests replace `load` to make it fail. */
export const lightboxChunk = {load: (): Promise<LightboxModule> => import('./Lightbox')};

let loaded: LightboxModule | undefined;
let loading: Promise<LightboxModule> | undefined;

/** The lightbox's module, if it has loaded. */
export function loadedLightbox(): LightboxModule | undefined {
  return loaded;
}

/** Loads the lightbox's module, once; after a failure, the next call tries again. */
export function loadLightbox(): Promise<LightboxModule> {
  if (loaded) return Promise.resolve(loaded);
  loading ??= lightboxChunk.load().then(
    module => {
      loaded = module;
      return module;
    },
    (error: unknown) => {
      loading = undefined;
      throw error;
    }
  );
  return loading;
}
