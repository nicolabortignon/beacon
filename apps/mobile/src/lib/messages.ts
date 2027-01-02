// User-facing copy for errors (British English; say what happened, then how to fix it).

import { SERVER_CHECK_TIMEOUT_MS, type ServerCheckError, type ServerUrlError } from '@beacon/core';
import { endsSession, type ApiError } from './api';

export function serverUrlErrorMessage(error: ServerUrlError): string {
  switch (error.kind) {
    case 'empty':
      return "Enter your organisation's Beacon address.";
    case 'invalid':
      return "This isn't a valid server address. Check it and try again.";
    case 'unsupported-scheme':
      return 'Use an address that starts with https:// or http://.';
  }
}

export function serverCheckErrorMessage(error: ServerCheckError): string {
  switch (error.kind) {
    case 'timeout':
      return `The server didn't respond within ${SERVER_CHECK_TIMEOUT_MS / 1000} seconds. Check the address and your connection, then try again.`;
    case 'unreachable':
      return "Can't reach this server. Check the address and that you're on the right network.";
    case 'unavailable':
      return `The server isn't available right now. Try again in a few minutes. (HTTP ${error.status})`;
    case 'not-beacon':
      return "This address doesn't point to a Beacon server. Check it with your IT team.";
  }
}

// API errors

export interface ErrorMessage {
  /** What happened, in a few words. */
  readonly title: string;
  /** How to fix it or what to do next. */
  readonly detail: string;
}

/** "Try again in 42 seconds." / "Try again in 2 minutes." */
export function retryAfterText(seconds: number | null): string {
  if (seconds === null || seconds <= 0) return 'Wait a moment, then try again.';
  if (seconds < 60) return `Try again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`;
  const minutes = Math.ceil(seconds / 60);
  return `Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`;
}

/** A message for a failed request. Screens with more context (sign-in) refine it. */
export function apiErrorMessage(error: ApiError): ErrorMessage {
  switch (error.kind) {
    case 'network':
      return { title: "Can't reach the server", detail: 'Check your connection, then try again.' };
    case 'timeout':
      return { title: 'The server is taking too long to answer', detail: 'Check your connection, then try again.' };
    case 'aborted':
      return { title: 'Cancelled', detail: 'Try again.' };
    case 'invalid-response':
      return {
        title: 'The server sent an unexpected answer',
        detail: 'Try again. If it keeps happening, check the server address with your IT team.',
      };
    case 'http':
      return httpErrorMessage(error);
  }
}

/** The text, trimmed; null when there's none. */
function nonBlank(text: string | null): string | null {
  const trimmed = text?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

function httpErrorMessage(error: Extract<ApiError, { kind: 'http' }>): ErrorMessage {
  switch (error.code) {
    case 'rate_limited':
      return { title: 'Too many attempts', detail: retryAfterText(error.retryAfterSeconds) };
    case 'unauthorized':
      return { title: 'Your session has ended', detail: 'Sign in again to continue.' };
    case 'password_changed':
      return { title: 'Your password was changed', detail: 'Sign in again.' };
    case 'forbidden':
      // The server's reason says what would let the person do it, e.g. "Join the group to post in it."
      // to an organisation owner or admin reading a group they're not in (Peacock).
      return { title: "You don't have permission to do that", detail: nonBlank(error.detail) ?? 'Ask an administrator if you need access.' };
    case 'not_found':
      return { title: "This isn't available any more", detail: 'It may have been removed. Go back and try again.' };
    case 'validation_failed':
      return { title: 'Some details need changing', detail: 'Check the highlighted fields, then try again.' };
    case 'setup_required':
      return { title: "This server isn't set up yet", detail: 'Ask your administrator to finish setting up Beacon, then try again.' };
    // v0.0.3: groups and posts
    case 'group_archived':
      return { title: 'This group is archived', detail: 'Its posts can still be read, but nobody can post, join or edit posts.' };
    case 'last_admin':
      return { title: 'A group needs at least one admin', detail: 'Make someone else an admin first.' };
    case 'company_group':
      return {
        title: 'This can’t be changed in the company-wide group',
        detail: 'Everyone in your organisation belongs to it, and its roles follow their organisation roles.',
      };
    case 'privacy_widening':
      return {
        title: 'This group can’t be made less private',
        detail: 'It already has posts, and they were written for a smaller audience.',
      };
    case 'pin_limit':
      return { title: 'This group already has 3 pinned posts', detail: 'Unpin one first, then try again.' };
    // Alpheratz: saved posts
    case 'saved_limit':
      return { title: 'You’ve saved 5,000 posts', detail: 'That’s the most Beacon keeps. Remove some from Saved first.' };
    // Gacrux: required groups
    case 'required_group':
      return {
        title: 'Your organisation requires this group',
        detail: 'Nobody it’s required for can leave or be removed, and it can’t be archived, until an owner or admin stops requiring it.',
      };
    default:
      break;
  }
  if (error.status === 429) return { title: 'Too many attempts', detail: retryAfterText(error.retryAfterSeconds) };
  if (error.status >= 500) return { title: "The server isn't available right now", detail: 'Try again in a few minutes.' };
  return { title: 'Something went wrong', detail: `The server answered with an error (HTTP ${error.status}). Try again.` };
}

/**
 * A dialog for an action that failed, such as signing out of a device: shown wherever the person
 * has scrolled to, unlike a message at the top of a long list. Null when the session has ended,
 * because the app is already back on sign-in with its own notice.
 */
export function failureDialog(title: string, error: ApiError): { readonly title: string; readonly message: string } | null {
  if (endsSession(error)) return null;
  const reason = apiErrorMessage(error);
  return { title, message: `${reason.title}. ${reason.detail}` };
}

/** Sign-in failures. Wrong details get one message: the server doesn't say which was wrong. */
export function signInErrorMessage(error: ApiError): ErrorMessage {
  if (error.kind === 'http' && error.code === 'invalid_credentials') {
    return { title: 'Email or password is incorrect', detail: 'Check them and try again. Passwords are case-sensitive.' };
  }
  if (error.kind === 'http' && (error.code === 'rate_limited' || error.status === 429)) {
    return { title: 'Too many sign-in attempts', detail: retryAfterText(error.retryAfterSeconds) };
  }
  return apiErrorMessage(error);
}
