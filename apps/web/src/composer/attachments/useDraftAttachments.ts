import {
  type Attachment,
  type AttachmentInput,
  type AttachmentKind,
  MEDIA_LIMITS
} from '@beacon/core';
import {useCallback, useEffect, useRef, useState} from 'react';
import {
  deleteUpload,
  isUploadAborted,
  type UploadHandle,
  uploadFailure,
  uploadFile
} from '../../lib/mediaApi';

/** The types the server keeps as images; it sniffs the bytes, so this is only a first guess. */
const IMAGE_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp'
]);

export type DraftStatus = 'uploading' | 'uploaded' | 'failed';

/** A file in the composer: on its way to the server, there, or refused. */
export interface DraftAttachment {
  /** Stable for the item's life in the composer, and made by no other page (see newKey). */
  key: string;
  /** From the file's type until the server answers, then the server's. */
  kind: AttachmentKind;
  name: string;
  size: number;
  /** What the image looks like: the reader's own copy (`blob:`), or the server's thumbnail. */
  previewUrl: string | null;
  status: DraftStatus;
  /** How much has gone, from 0 to 1. */
  progress: number;
  /** The server's record, once it has the file (or the post's, when editing). */
  attachment: Attachment | null;
  /** The image's description, as typed. */
  altText: string;
  /** Why it failed. */
  error: string | null;
  /** Whether trying again could work. */
  canRetry: boolean;
  /** Attached to the post being edited: removing it deletes nothing until the post is saved. */
  isExisting: boolean;
}

export interface DraftAttachments {
  items: readonly DraftAttachment[];
  /** The list as it is now, between renders too. */
  latest: () => readonly DraftAttachment[];
  /**
   * Adds files and starts uploading them, up to the limit. Returns the items it took, in order,
   * so images can be placed in the text as they upload.
   */
  add: (files: readonly File[]) => readonly DraftAttachment[];
  /** Stops an upload, and deletes the file from the server if it had arrived. */
  cancel: (key: string) => void;
  /** Takes an item out, deleting a new upload from the server. */
  remove: (key: string) => void;
  retry: (key: string) => void;
  setAltText: (key: string, altText: string) => void;
  /** Empties the composer after posting: the uploads now belong to the post. */
  reset: () => void;
  /**
   * Gives the changes up (an edit cancelled): stops the uploads on their way and deletes the new
   * ones from the server, settling once the server has answered every delete, however it did.
   * The post's own attachments stay.
   */
  abandon: () => Promise<void>;
  /** Why some files weren't added, until the next change. */
  notice: string | null;
  isUploading: boolean;
  hasFailed: boolean;
  /** The list differs from the post's (when editing), or has anything (when writing). */
  isChanged: boolean;
  /** The most files it takes. */
  limit: number;
  /** What to send with the post, in order. */
  inputs: () => AttachmentInput[];
  /** The uploaded attachments with their descriptions, in order. */
  attachments: () => Attachment[];
}

/**
 * A key no other composer, tab or page load makes: image nodes carry theirs in Lexical's clipboard
 * (ImageNode), so an image copied in one composer and pasted into another finds none of that one's
 * attachments, and shows as removed. 32 random hex digits (not `crypto.randomUUID`, which browsers
 * only offer on HTTPS pages, and a Beacon server may be reached over plain HTTP).
 */
function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `attachment-${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** A description as the server keeps it: one line, trimmed. */
export function cleanAltText(altText: string): string {
  return altText.replace(/[\p{Cc}\u2028\u2029]/gu, ' ');
}

function inputOf(item: DraftAttachment): AttachmentInput {
  const id = item.attachment!.id;
  return item.kind === 'image' ? {id, altText: cleanAltText(item.altText).trim()} : {id};
}

function uploadedOf(items: readonly DraftAttachment[]): DraftAttachment[] {
  return items.filter(item => item.status === 'uploaded' && item.attachment !== null);
}

function existingItem(attachment: Attachment): DraftAttachment {
  return {
    key: newKey(),
    kind: attachment.kind,
    name: attachment.name,
    size: attachment.size,
    previewUrl:
      attachment.kind === 'image' ? (attachment.urls.thumb ?? attachment.urls.full) : null,
    status: 'uploaded',
    progress: 1,
    attachment,
    altText: attachment.altText,
    error: null,
    canRetry: false,
    isExisting: true
  };
}

/**
 * The reader's own copy of an image, to show before the server answers. Not for GIFs, which could
 * be animated: they wait for the server's still.
 */
function localPreview(file: File): string | null {
  if (!IMAGE_TYPES.has(file.type) || file.type === 'image/gif') return null;
  return typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null;
}

function forgetPreview(url: string | null): void {
  if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
}

/** Deletes an upload nobody will post. If that fails, the server deletes it after a day. */
function discard(id: string): Promise<void> {
  return deleteUpload(id).catch(() => {});
}

function percent(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}

/**
 * Uploads that overlap, for announcing them together. One file alone is announced as it goes
 * (each quarter, then "uploaded"); several, only as a whole: each quarter of all their bytes,
 * then a summary once none is left on its way. Failures are always announced.
 */
interface Batch {
  /** Its files still in the composer. */
  keys: Set<string>;
  /** The most files it has had at once: more than one means it's announced as a whole. */
  peak: number;
  /** The last quarter announced. */
  announced: number;
}

/** How a batch went, once none of its files is on its way; nothing if a failure said it all. */
function summaryOf(items: readonly DraftAttachment[]): string | null {
  const count = items.length;
  const uploaded = items.filter(item => item.status === 'uploaded').length;
  if (count === 0) return null;
  if (uploaded === count) return count === 1 ? '1 file uploaded.' : `${count} files uploaded.`;
  if (uploaded === 0) return count === 1 ? null : `None of the ${count} files were uploaded.`;
  return `${uploaded} of ${count} files uploaded.`;
}

/**
 * The files being attached to a post (or a chat message), each uploaded as soon as it's added:
 * progress, cancelling, removing, trying again and descriptions. At most `limit`, by default
 * MEDIA_LIMITS.maxAttachments. `announce` tells screen readers what's happening (see
 * AttachmentTray's live region).
 */
export function useDraftAttachments({
  initial,
  announce,
  limit = MEDIA_LIMITS.maxAttachments,
  discardsWhenGone = false
}: {
  /** The post's attachments, when editing it. */
  initial?: readonly Attachment[];
  announce: (message: string) => void;
  /** The most files it takes: a post's unless given (a chat message's). */
  limit?: number;
  /**
   * Going away (unmounted) also deletes its new uploads from the server, without waiting for the
   * answers: for a draft nothing else keeps (a chat message's), so nothing waits a day for the
   * server's clean-up. Otherwise they stay for what posts them.
   */
  discardsWhenGone?: boolean;
}): DraftAttachments {
  const [items, setItems] = useState<DraftAttachment[]>(() => (initial ?? []).map(existingItem));
  const [notice, setNotice] = useState<string | null>(null);
  // The list as it is now, for callbacks that run between renders.
  const current = useRef(items);
  const handles = useRef(new Map<string, UploadHandle>());
  const files = useRef(new Map<string, File>());
  const batch = useRef<Batch | null>(null);
  const say = useRef(announce);
  const discardsOnUnmount = useRef(discardsWhenGone);
  useEffect(() => {
    say.current = announce;
    discardsOnUnmount.current = discardsWhenGone;
  });
  // The post's list as it was when editing began.
  const [initialInputs] = useState(() => JSON.stringify(uploadedOf(items).map(inputOf)));

  const commit = useCallback((change: (list: DraftAttachment[]) => DraftAttachment[]) => {
    current.current = change(current.current);
    setItems(current.current);
  }, []);

  const patch = useCallback(
    (key: string, fields: Partial<DraftAttachment>) =>
      commit(list => list.map(item => (item.key === key ? {...item, ...fields} : item))),
    [commit]
  );

  const drop = useCallback(
    (key: string) => {
      const item = current.current.find(candidate => candidate.key === key);
      forgetPreview(item?.previewUrl ?? null);
      files.current.delete(key);
      commit(list => list.filter(candidate => candidate.key !== key));
      setNotice(null);
    },
    [commit]
  );

  /**
   * Says `message` (if any) and, once none of the batch's files is on its way, how a batch of
   * several went, in the same breath so neither replaces the other.
   */
  const settleBatch = useCallback((message?: string) => {
    const group = batch.current;
    const members = group ? current.current.filter(item => group.keys.has(item.key)) : [];
    let summary: string | null = null;
    if (group && !members.some(item => item.status === 'uploading')) {
      batch.current = null;
      if (group.peak > 1) summary = summaryOf(members);
    }
    const words = [message, summary].filter(Boolean).join(' ');
    if (words !== '') say.current(words);
  }, []);

  const start = useCallback(
    (key: string, file: File) => {
      const group = (batch.current ??= {keys: new Set(), peak: 0, announced: 0});
      group.keys.add(key);
      group.peak = Math.max(group.peak, group.keys.size);
      const handle = uploadFile(file, fraction => {
        patch(key, {progress: fraction});
        // Screen readers hear each quarter, not every step: of this file alone, or of all the
        // files on their way.
        if (batch.current !== group) return;
        const sending = current.current.filter(
          item => group.keys.has(item.key) && item.status !== 'failed'
        );
        const bytes = sending.reduce((sum, item) => sum + item.size, 0);
        const sent = sending.reduce((sum, item) => sum + item.size * item.progress, 0);
        const quarter = Math.floor((bytes > 0 ? sent / bytes : fraction) * 4) / 4;
        if (quarter <= group.announced || quarter >= 1) return;
        group.announced = quarter;
        say.current(
          group.peak > 1
            ? `Uploading ${sending.length} files: ${percent(quarter)}.`
            : `${file.name}: ${percent(quarter)} uploaded.`
        );
      });
      handles.current.set(key, handle);
      handle.result.then(
        upload => {
          handles.current.delete(key);
          const item = current.current.find(candidate => candidate.key === key);
          if (!item) {
            // Cancelled or removed while the answer was on its way.
            discard(upload.id);
            return;
          }
          let previewUrl = item.previewUrl;
          if (upload.kind === 'file') {
            forgetPreview(previewUrl);
            previewUrl = null;
          } else if (previewUrl === null) {
            previewUrl = upload.urls.thumb ?? upload.urls.full;
          }
          patch(key, {
            status: 'uploaded',
            progress: 1,
            attachment: upload,
            kind: upload.kind,
            name: upload.name,
            previewUrl,
            altText: upload.kind === 'image' ? item.altText : ''
          });
          settleBatch(group.peak > 1 ? undefined : `${file.name} uploaded.`);
        },
        (error: unknown) => {
          handles.current.delete(key);
          if (isUploadAborted(error) || !current.current.some(item => item.key === key)) return;
          const {message, canRetry} = uploadFailure(error);
          patch(key, {status: 'failed', error: message, canRetry});
          settleBatch(`${file.name} wasn’t uploaded. ${message}`);
        }
      );
    },
    [patch, settleBatch]
  );

  const add = useCallback(
    (added: readonly File[]): readonly DraftAttachment[] => {
      if (added.length === 0) return [];
      const room = Math.max(0, limit - current.current.length);
      const accepted = added.slice(0, room);
      const left = added.length - accepted.length;
      setNotice(
        left === 0
          ? null
          : `You can attach up to ${limit} files. ` +
              `${left === 1 ? '1 wasn’t' : `${left} weren’t`} added.`
      );
      if (accepted.length === 0) return [];
      const fresh = accepted.map((file): DraftAttachment => {
        const isEmpty = file.size === 0;
        return {
          key: newKey(),
          kind: IMAGE_TYPES.has(file.type) ? 'image' : 'file',
          name: file.name,
          size: file.size,
          previewUrl: isEmpty ? null : localPreview(file),
          status: isEmpty ? 'failed' : 'uploading',
          progress: 0,
          attachment: null,
          altText: '',
          error: isEmpty ? 'This file is empty.' : null,
          canRetry: false,
          isExisting: false
        };
      });
      commit(list => [...list, ...fresh]);
      fresh.forEach((item, index) => {
        if (item.status !== 'uploading') return;
        const file = accepted[index]!;
        files.current.set(item.key, file);
        start(item.key, file);
      });
      const uploading = fresh.filter(item => item.status === 'uploading');
      if (uploading.length > 0) {
        say.current(
          `Uploading ${uploading.length === 1 ? uploading[0]!.name : `${uploading.length} files`}.`
        );
      }
      return fresh;
    },
    [commit, start, limit]
  );

  // Cancelling (while uploading) and removing (after) both stop the upload if it's on its way,
  // and delete a new upload from the server if it arrived. The post's own attachments stay until
  // the edit is saved.
  const takeOut = useCallback(
    (key: string, message: (name: string) => string) => {
      const item = current.current.find(candidate => candidate.key === key);
      if (!item) return;
      const handle = handles.current.get(key);
      handles.current.delete(key);
      handle?.abort();
      if (item.attachment && !item.isExisting) discard(item.attachment.id);
      drop(key);
      batch.current?.keys.delete(key);
      settleBatch(message(item.name));
    },
    [drop, settleBatch]
  );

  const cancel = useCallback(
    (key: string) => takeOut(key, name => `Upload of ${name} cancelled.`),
    [takeOut]
  );

  const remove = useCallback((key: string) => takeOut(key, name => `${name} removed.`), [takeOut]);

  const retry = useCallback(
    (key: string) => {
      const file = files.current.get(key);
      const item = current.current.find(candidate => candidate.key === key);
      if (!file || !item || item.status !== 'failed' || !item.canRetry) return;
      patch(key, {status: 'uploading', progress: 0, error: null, canRetry: false});
      start(key, file);
      say.current(`Uploading ${item.name}.`);
    },
    [patch, start]
  );

  const setAltText = useCallback(
    (key: string, altText: string) => patch(key, {altText: cleanAltText(altText)}),
    [patch]
  );

  const reset = useCallback(() => {
    for (const handle of handles.current.values()) handle.abort();
    handles.current.clear();
    for (const item of current.current) forgetPreview(item.previewUrl);
    files.current.clear();
    batch.current = null;
    commit(() => []);
    setNotice(null);
  }, [commit]);

  const abandon = useCallback(async () => {
    const deletes = current.current
      .filter(item => item.attachment && !item.isExisting)
      .map(item => discard(item.attachment!.id));
    reset();
    await Promise.allSettled(deletes);
  }, [reset]);

  // When the composer goes: nothing more to upload, and the previews can go (and, if asked, the
  // new uploads, as best it can).
  useEffect(
    () => () => {
      for (const handle of handles.current.values()) handle.abort();
      handles.current.clear();
      for (const item of current.current) {
        forgetPreview(item.previewUrl);
        if (discardsOnUnmount.current && item.attachment && !item.isExisting) {
          void discard(item.attachment.id);
        }
      }
    },
    []
  );

  const latest = useCallback(() => current.current, []);
  const inputs = useCallback(() => uploadedOf(current.current).map(inputOf), []);
  const attachments = useCallback(
    () =>
      uploadedOf(current.current).map(item => ({
        ...item.attachment!,
        altText: item.kind === 'image' ? cleanAltText(item.altText).trim() : ''
      })),
    []
  );

  const isUploading = items.some(item => item.status === 'uploading');
  const hasFailed = items.some(item => item.status === 'failed');

  // Closing or reloading the page would stop the uploads: the browser asks first.
  useEffect(() => {
    if (!isUploading) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [isUploading]);
  const isChanged =
    items.some(item => item.status !== 'uploaded') ||
    JSON.stringify(uploadedOf(items).map(inputOf)) !== initialInputs;

  return {
    items,
    latest,
    add,
    cancel,
    remove,
    retry,
    setAltText,
    reset,
    abandon,
    notice,
    isUploading,
    hasFailed,
    isChanged,
    limit,
    inputs,
    attachments
  };
}
