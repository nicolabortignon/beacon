// Runs the composer's attachments (state.ts) against the device and the server: prepares each
// picked file (HEIC to JPEG, a copy under its own name) one at a time, since decoding a photo takes
// a lot of memory, uploads two at a time with progress, and cancels, retries and removes on request. A finished upload that's removed, or left behind when the
// composer closes without posting, is deleted from the server straight away instead of waiting for
// its 24-hour clean-up. The device-facing parts are injected (native.ts in the app, fakes in tests).

import type { Attachment, AttachmentInput } from '@beacon/core';
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import type { ApiClient } from '../api';
import { deleteUpload, uploadAttachment, type UploadTransport } from '../mediaApi';
import {
  attachmentInputs,
  attachmentsReducer,
  initialAttachmentsState,
  slotsFor,
  summarise,
  uploadFailure,
  uploadsToStart,
  type AttachmentsSummary,
  type DraftAttachment,
  type LocalFile,
} from './state';

/** A photo or file just picked, and whether it must become a JPEG first. */
export interface PickedFile {
  readonly file: LocalFile;
  readonly convert: boolean;
}

export interface AttachmentDeps {
  /** Makes a picked file ready to upload: converted if asked, and copied under its name. Throws when it can't. */
  readonly prepare: (picked: PickedFile, key: string) => Promise<LocalFile>;
  readonly transport: UploadTransport;
  /** Deletes a prepared copy that's no longer needed. Best effort. */
  readonly discard: (file: LocalFile) => void;
}

export interface ComposerAttachments {
  readonly items: readonly DraftAttachment[];
  readonly summary: AttachmentsSummary;
  /** Room left under the limit of 10. */
  readonly remaining: number;
  /** The post's `attachments`: finished items in order. */
  readonly inputs: AttachmentInput[];
  /** Adds what fits under the limit and starts on it; returns how many were left out. */
  add(files: readonly PickedFile[]): number;
  /** Cancels an upload in flight, or removes an item (deleting its upload if this composer made it). */
  remove(key: string): void;
  retry(key: string): void;
  setAltText(key: string, text: string): void;
  /** Editing: starts from the post's attachments. */
  load(attachments: readonly Attachment[]): void;
  /**
   * True while a post with these uploads is being sent, and once it has been: closing the composer
   * then leaves them alone. False again when sending fails.
   */
  keepUploads(keep: boolean): void;
  /**
   * A chat message took the finished uploads (its outbox sends them): the composer starts empty
   * again, for the next message. Those uploads stay on the server, and the device copies go.
   * Anything unfinished is cancelled, as if removed.
   */
  clearSent(): void;
}

const PREPARE_FAILED_PHOTO = 'This photo couldn’t be converted to JPEG. Try another one.';
const PREPARE_FAILED_FILE = 'This file couldn’t be read. Try another one.';

let nextKey = 0;
const newKey = () => `new:${Date.now().toString(36)}:${(nextKey++).toString(36)}`;

export function useComposerAttachments(api: ApiClient, deps: AttachmentDeps): ComposerAttachments {
  const [state, dispatch] = useReducer(attachmentsReducer, initialAttachmentsState);
  // Read by callbacks and clean-up, which outlive the render that made them.
  const latest = useRef({ api, deps, items: state.items });
  useEffect(() => {
    latest.current = { api, deps, items: state.items };
  });
  const uploads = useRef(new Map<string, AbortController>());
  const keep = useRef(false);
  const unmounted = useRef(false);
  // Preparations run one after another: the last one queued.
  const preparing = useRef<Promise<void>>(Promise.resolve());

  const prepare = useCallback(async (key: string, picked: PickedFile) => {
    /** Still in the composer: not removed, and the composer is open. */
    const wanted = () => !unmounted.current && latest.current.items.some((item) => item.key === key);
    // Removed while it waited, or the composer closed: never prepared.
    if (!wanted()) return;
    try {
      const file = await latest.current.deps.prepare(picked, key);
      if (wanted()) dispatch({ type: 'prepared', key, file });
      else latest.current.deps.discard(file);
    } catch {
      dispatch({ type: 'failed', key, error: { message: picked.convert ? PREPARE_FAILED_PHOTO : PREPARE_FAILED_FILE, retryable: false } });
    }
  }, []);

  const add = useCallback(
    (files: readonly PickedFile[]): number => {
      const { accepted, dropped } = slotsFor(latest.current.items, files.length);
      // What doesn't fit is only the pickers' copies: they go now.
      for (const { file } of files.slice(accepted)) latest.current.deps.discard(file);
      const added = files.slice(0, accepted).map((picked) => ({ key: newKey(), picked }));
      if (added.length === 0) return dropped;
      // Counted now, so a second pick before this render can't go over the limit.
      latest.current = { ...latest.current, items: [...latest.current.items, ...added.map(({ key, picked }) => ({ key, altText: '', status: 'preparing' as const, file: picked.file }))] };
      dispatch({ type: 'added', items: added.map(({ key, picked }) => ({ key, file: picked.file, preparing: true })) });
      for (const { key, picked } of added) preparing.current = preparing.current.then(() => prepare(key, picked));
      return dropped;
    },
    [prepare],
  );

  // Start queued uploads whenever a slot is free.
  useEffect(() => {
    for (const key of uploadsToStart(state.items)) {
      const item = state.items.find((candidate) => candidate.key === key);
      if (item === undefined || item.status !== 'queued') continue;
      const controller = new AbortController();
      uploads.current.set(key, controller);
      dispatch({ type: 'started', key });
      const { api: client, deps: current } = latest.current;
      uploadAttachment(client, current.transport, { uri: item.file.uri, mimeType: item.file.mimeType }, {
        signal: controller.signal,
        onProgress: (fraction) => dispatch({ type: 'progress', key, fraction }),
      }).then((result) => {
        if (uploads.current.get(key) === controller) uploads.current.delete(key);
        if (controller.signal.aborted) return;
        if (result.ok) dispatch({ type: 'uploaded', key, attachment: result.data });
        else dispatch({ type: 'failed', key, error: uploadFailure(result.error) });
      });
    }
  }, [state.items]);

  const remove = useCallback((key: string) => {
    const item = latest.current.items.find((candidate) => candidate.key === key);
    // Gone now, so a preparation finishing before the next render knows.
    latest.current = { ...latest.current, items: latest.current.items.filter((candidate) => candidate.key !== key) };
    uploads.current.get(key)?.abort();
    uploads.current.delete(key);
    if (item?.status === 'done' && !item.existing) deleteUpload(latest.current.api, item.attachment.id).catch(() => undefined);
    if (item !== undefined && item.file !== null && !(item.status === 'done' && item.existing)) latest.current.deps.discard(item.file);
    dispatch({ type: 'removed', key });
  }, []);

  const retry = useCallback((key: string) => dispatch({ type: 'retry', key }), []);
  const setAltText = useCallback((key: string, text: string) => dispatch({ type: 'alt-text', key, text }), []);
  const load = useCallback((attachments: readonly Attachment[]) => dispatch({ type: 'loaded', attachments }), []);
  const keepUploads = useCallback((value: boolean) => {
    keep.current = value;
  }, []);

  const clearSent = useCallback(() => {
    const { deps: current, items } = latest.current;
    // Gone now, so a preparation finishing before the next render knows.
    latest.current = { ...latest.current, items: [] };
    for (const item of items) {
      uploads.current.get(item.key)?.abort();
      uploads.current.delete(item.key);
      if (item.file !== null && !(item.status === 'done' && item.existing)) current.discard(item.file);
    }
    dispatch({ type: 'cleared' });
  }, []);

  // Closing the composer: stop what's running, tidy the device, and delete uploads nobody will use.
  useEffect(() => {
    unmounted.current = false;
    const running = uploads.current;
    return () => {
      unmounted.current = true;
      for (const controller of running.values()) controller.abort();
      running.clear();
      const { api: client, deps: current, items } = latest.current;
      for (const item of items) {
        if (item.file !== null && !(item.status === 'done' && item.existing)) current.discard(item.file);
        if (!keep.current && item.status === 'done' && !item.existing) deleteUpload(client, item.attachment.id).catch(() => undefined);
      }
    };
  }, []);

  const summary = useMemo(() => summarise(state.items), [state.items]);
  const inputs = useMemo(() => attachmentInputs(state.items), [state.items]);
  const remaining = slotsFor(state.items, Number.MAX_SAFE_INTEGER).accepted;

  return { items: state.items, summary, remaining, inputs, add, remove, retry, setAltText, load, keepUploads, clearSent };
}
