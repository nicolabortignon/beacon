// The files Beacon keeps of people's media in the cache folder, and when they go:
// - downloads: attachments downloaded for the share sheet (download.ts), one folder each;
// - upload copies: picked photos and files staged under their own names (attachments/native.ts);
// - the pickers' own copies, in the folders expo-image-picker and expo-document-picker use.
// All of them are deleted when the app is signed out (useMediaCaches.ts), so the next person on a
// shared phone finds none of them. At launch, upload and picker copies a crash or a force-quit left
// behind are deleted, with downloads older than an hour: once shared, a download waits that long
// because on Android the app it went to may read it after the share sheet has closed.

import { Directory, File, Paths } from 'expo-file-system';

export const DOWNLOADS_DIRECTORY = 'beacon-downloads';
export const STAGING_DIRECTORY = 'beacon-uploads';
/** Where expo-image-picker and expo-document-picker copy what's picked, on both platforms. */
const PICKER_DIRECTORIES = ['ImagePicker', 'DocumentPicker'] as const;
/** How long a download stays once shared, unless the app is signed out first. */
export const DOWNLOAD_MAX_AGE_MS = 60 * 60 * 1000;

/** Letters, digits, `_` and `-` only, so an ID or key names one folder and can't point elsewhere. */
function folderName(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, '-');
}

/** Where an attachment is downloaded to. */
export function downloadFolder(attachmentId: string): Directory {
  return new Directory(Paths.cache, DOWNLOADS_DIRECTORY, folderName(attachmentId));
}

/** Where a picked photo or file is copied for its upload. */
export function stagingFolder(key: string): Directory {
  return new Directory(Paths.cache, STAGING_DIRECTORY, folderName(key));
}

/** Deletes a file or folder if it's there. Best effort: in the end, the cache is the system's to clear. */
export function deleteQuietly(entry: Directory | File): void {
  try {
    if (entry.exists) entry.delete();
  } catch {
    // Nothing more to do.
  }
}

/** The newest change to any file in a download folder, or null when it has none that can be read. */
function lastChange(folder: Directory): number | null {
  let newest: number | null = null;
  for (const entry of folder.list()) {
    const changed = entry instanceof File ? entry.lastModified : null;
    if (changed !== null && (newest === null || changed > newest)) newest = changed;
  }
  return newest;
}

/** Deletes downloads older than DOWNLOAD_MAX_AGE_MS, and empty ones, except the folders named in `keep`. */
export function sweepDownloads(now: number, keep: readonly string[] = []): void {
  let entries: (Directory | File)[];
  try {
    const root = new Directory(Paths.cache, DOWNLOADS_DIRECTORY);
    if (!root.exists) return;
    entries = root.list();
  } catch {
    return;
  }
  for (const entry of entries) {
    if (keep.includes(entry.name)) continue;
    try {
      const changed = entry instanceof Directory ? lastChange(entry) : null;
      if (changed === null || now - changed > DOWNLOAD_MAX_AGE_MS) deleteQuietly(entry);
    } catch {
      // A folder that can't be read now is swept another time.
    }
  }
}

/** Upload copies, and the pickers' copies. */
function deleteCopies(): void {
  for (const name of [STAGING_DIRECTORY, ...PICKER_DIRECTORIES]) deleteQuietly(new Directory(Paths.cache, name));
}

/** At launch: upload and picker copies left behind, and downloads that have aged out. */
export function sweepMediaFiles(now: number): void {
  deleteCopies();
  sweepDownloads(now);
}

/** Signed out: every download, every upload copy and every picker copy. */
export function deleteMediaFiles(): void {
  deleteQuietly(new Directory(Paths.cache, DOWNLOADS_DIRECTORY));
  deleteCopies();
}
