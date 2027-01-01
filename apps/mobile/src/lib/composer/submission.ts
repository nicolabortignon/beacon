// Sending from the composer: whether there's anything to send, and sending a new post exactly once.
// Its Idempotency-Key makes a retry after a lost answer return the post that was created instead of
// posting it twice, so a key is reused only to retry the very same post to the same group, after a
// failure that leaves it unclear whether the post was created. Pure, so it can be unit-tested in Node.

import { IDEMPOTENCY_KEY_HEADER, type AttachmentInput, type CreatePostRequest, type PollInput, type Post, type UpdatePostRequest } from '@beacon/core';
import type { ApiError, ApiResult } from '../api';
import { formFailure } from '../forms';
import type { ErrorMessage } from '../messages';
import { checkBody, type BodyCheck } from './limits';
import { prepareBody } from './segments';

export interface ComposerStatus {
  readonly check: BodyCheck;
  /** Something worth keeping if the person leaves: text in a new post, any change to an edit. */
  readonly dirty: boolean;
  /** Posting is allowed here, the body is one the server takes, and an edit changes the post. */
  readonly canSend: boolean;
}

/** A body the server refused (`validation_failed` on `body`), and why, in its words. */
export interface BodyRejection {
  readonly body: string;
  readonly message: string;
}

export interface ComposerStatusOptions {
  readonly editing: boolean;
  readonly initialBody: string;
  readonly allowed: boolean;
  readonly rejected?: BodyRejection | null;
  /** Attachments ready to send: with one, the body may be empty (the plan's post rules). */
  readonly attachmentCount?: number;
  /** Photos or files in the composer, finished or not: worth keeping if the person leaves. */
  readonly hasMedia?: boolean;
  /** Editing: the attachments, their descriptions or the link preview changed. */
  readonly otherChanges?: boolean;
}

/**
 * What the composer's text allows, from its serialised source. While the body is the one the server
 * refused, its message is the problem, shown and blocking like the composer's own checks.
 */
export function composerStatus(source: string, options: ComposerStatusOptions): ComposerStatus {
  const checked = checkBody(source);
  const rejection = options.rejected?.body === checked.body ? options.rejected.message : null;
  const check = rejection !== null && checked.problem === null ? { ...checked, problem: rejection } : checked;
  const otherChanges = options.otherChanges === true;
  const dirty = options.editing ? source !== options.initialBody || otherChanges : source.trim() !== '' || options.hasMedia === true;
  const changesPost = !options.editing || check.body !== prepareBody(options.initialBody) || otherChanges;
  const hasContent = !check.empty || (options.attachmentCount ?? 0) > 0;
  return { check, dirty, canSend: options.allowed && hasContent && check.problem === null && changesPost };
}

/**
 * How a failed send is shown: the server's message about the body, like the composer's own checks,
 * for as long as the body stays as sent; anything else as an alert.
 */
export function sendFailure(error: ApiError, body: string): { readonly rejected: BodyRejection | null; readonly alert: ErrorMessage | null } {
  const failure = formFailure(error, ['body'] as const);
  const message = failure.fieldErrors.body;
  return { rejected: message === undefined ? null : { body, message }, alert: failure.alert };
}

export interface Draft {
  readonly groupId: string;
  /** For telling the person where an earlier try may have gone. */
  readonly groupName: string;
  readonly body: string;
  /** In display order, with descriptions. */
  readonly attachments?: readonly AttachmentInput[];
  /** `false` when the person removed the link preview. */
  readonly linkPreview?: boolean;
  /** A poll created with the post. A retry is the same post only with the same poll. */
  readonly poll?: PollInput | null;
}

/**
 * `POST /groups/{id}/posts` for a draft: the one request builder for new posts. Attachments, the
 * link preview setting and the poll go only when there are some, it's set and there is one: the
 * server refuses null for the first two. A post has a poll or attachments, never both (the composer
 * offers one or the other).
 */
export function createRequest(draft: Draft): CreatePostRequest {
  const request: CreatePostRequest = { body: draft.body };
  if (draft.attachments !== undefined && draft.attachments.length > 0) request.attachments = draft.attachments.map((input) => ({ ...input }));
  if (draft.linkPreview !== undefined) request.linkPreview = draft.linkPreview;
  if (draft.poll != null) request.poll = { ...draft.poll, options: [...draft.poll.options] };
  return request;
}

export interface EditDraft {
  /** The body as it would be sent. */
  readonly body: string;
  /** The post's body when it was opened. */
  readonly initialBody: string;
  readonly attachments: readonly AttachmentInput[];
  /** True when the list differs from the post's (see attachments/state.ts). */
  readonly attachmentsChanged: boolean;
  readonly linkPreview?: boolean;
}

/** `PATCH /posts/{id}` with only what changed; `attachments` is always the whole list. */
export function editRequest(edit: EditDraft): UpdatePostRequest {
  const request: UpdatePostRequest = {};
  if (edit.body !== prepareBody(edit.initialBody)) request.body = edit.body;
  if (edit.attachmentsChanged) request.attachments = edit.attachments.map((input) => ({ ...input }));
  if (edit.linkPreview !== undefined) request.linkPreview = edit.linkPreview;
  return request;
}

const sameAttachments = (a: readonly AttachmentInput[] = [], b: readonly AttachmentInput[] = []) =>
  a.length === b.length && a.every((input, index) => input.id === b[index]!.id && (input.altText ?? '') === (b[index]!.altText ?? ''));

const samePoll = (a: PollInput | null | undefined, b: PollInput | null | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The same post to the same group: body, attachments (order and descriptions too), link preview setting and poll. */
function sameDraft(a: Draft, b: Draft): boolean {
  return a.groupId === b.groupId && a.body === b.body && sameAttachments(a.attachments, b.attachments) && a.linkPreview === b.linkPreview && samePoll(a.poll, b.poll);
}

/** A send that may have created the post although no success came back. */
export interface Attempt extends Draft {
  readonly key: string;
}

export interface SendOutcome {
  readonly result: ApiResult<Post>;
  /** Kept for retrying the same post when it's unclear whether it was created; null otherwise. */
  readonly unclear: Attempt | null;
}

/** True when the post may have been created anyway: no answer, a server error, or an answer that couldn't be read. */
export function mayHaveBeenCreated(error: ApiError): boolean {
  switch (error.kind) {
    case 'network':
    case 'timeout':
    case 'invalid-response':
    case 'aborted':
      return true;
    case 'http':
      return error.status >= 500;
  }
}

/** True when the server turned the key down because it was used for a different request. */
export function isKeyRejected(error: ApiError): boolean {
  const header = IDEMPOTENCY_KEY_HEADER.toLowerCase();
  return error.kind === 'http' && error.status === 422 && error.fieldErrors.some((problem) => problem.field.toLowerCase() === header);
}

/**
 * Whether a refusal answers for an earlier try sent with the same key: only a refusal of the post
 * itself (`validation_failed`) does, since the server looks the key up before it checks the post.
 * Anything else (429, 403, 404, 409) says nothing about whether that try, which may still be on its
 * way, created the post. The same rule as for comments (engagement/commentSubmission.ts).
 */
const settlesEarlierTry = (error: ApiError) => error.kind === 'http' && error.code === 'validation_failed';

/**
 * Creates the post: with the unclear attempt's key when this is the same post to the same group,
 * otherwise with a new key. A key the server turns down gets one more try with a new key. When the
 * unclear attempt's key was reused and the answer doesn't settle whether it created the post, it's
 * kept, so the next try reuses the key again. `create` also gets the whole draft, for the parts of
 * the request beyond the body.
 */
export async function sendPost(
  create: (groupId: string, body: string, key: string, draft: Draft) => Promise<ApiResult<Post>>,
  draft: Draft,
  unclear: Attempt | null,
  newKey: () => string,
): Promise<SendOutcome> {
  const reused = unclear !== null && sameDraft(unclear, draft) ? unclear : null;
  let key = reused?.key ?? newKey();
  let result = await create(draft.groupId, draft.body, key, draft);
  if (!result.ok && isKeyRejected(result.error)) {
    key = newKey();
    result = await create(draft.groupId, draft.body, key, draft);
  }
  if (result.ok) return { result, unclear: null };
  if (mayHaveBeenCreated(result.error)) return { result, unclear: { ...draft, key } };
  return { result, unclear: reused !== null && !settlesEarlierTry(result.error) ? reused : null };
}

/**
 * The unclear send to warn about before sending: one whose draft has changed since. The change gets
 * a new key, so if the earlier try was posted, both will be.
 */
export function changedSinceUnclear(unclear: Attempt | null, draft: Draft): Attempt | null {
  if (unclear === null) return null;
  return sameDraft(unclear, draft) ? null : unclear;
}

export function earlierTryWarning(unclear: Attempt): string {
  return `Your earlier try may have been posted in ‘${unclear.groupName}’.`;
}

/** Line endings and surrounding space, which the server may tidy. */
const comparable = (body: string) => body.replace(/\r\n?/g, '\n').normalize('NFC').trim();

/**
 * True when the post that came back isn't the one sent: an earlier post returned for its key. The
 * composer then says what was posted instead of closing.
 */
export function postedDifferently(draft: Draft, post: Pick<Post, 'group' | 'body' | 'attachments'>): boolean {
  const posted = post.attachments.map((attachment): AttachmentInput => (attachment.kind === 'image' ? { id: attachment.id, altText: attachment.altText.trim() } : { id: attachment.id }));
  const sent = (draft.attachments ?? []).map((input): AttachmentInput => (input.altText === undefined ? { id: input.id } : { id: input.id, altText: input.altText.trim() }));
  return post.group.id !== draft.groupId || comparable(post.body) !== comparable(draft.body) || !sameAttachments(sent, posted);
}
