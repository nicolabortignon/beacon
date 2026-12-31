// User-facing copy for connection errors (British English; say what happened, then how to fix it).

import { SERVER_CHECK_TIMEOUT_MS, type ServerCheckError, type ServerUrlError } from '@beacon/core';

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
