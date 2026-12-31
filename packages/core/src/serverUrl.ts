// Normalises the server address a person types when connecting an app to their Beacon server.

export type ServerUrlError =
  | { readonly kind: 'empty' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'unsupported-scheme'; readonly scheme: string };

export type NormalizeServerUrlResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly error: ServerUrlError };

const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
const PORT_AFTER_COLON = /^\d+(?:[/?#]|$)/;
// Only the http(s) typo; "beacon.example.com//feed" is a host followed by a path.
const SCHEME_MISSING_COLON = /^https?\/\//i;

/**
 * Turns user input such as `beacon.example.com/feed` or `192.168.1.103:8100` into a server
 * origin (`https://beacon.example.com`, `https://192.168.1.103:8100`).
 *
 * - Trims whitespace and adds `https://` when no scheme is given; an explicit `http://` is kept.
 * - Keeps only scheme, host and port: paths, query strings, fragments, trailing slashes,
 *   credentials and default ports are dropped. Scheme and host are lower-cased.
 * - Rejects empty input, schemes other than http(s), and anything that isn't a valid address.
 */
export function normalizeServerUrl(input: string): NormalizeServerUrlResult {
  const trimmed = input.trim();
  if (trimmed === '') return failure({ kind: 'empty' });

  const scheme = explicitScheme(trimmed);
  if (scheme !== undefined && scheme !== 'http' && scheme !== 'https') {
    return failure({ kind: 'unsupported-scheme', scheme });
  }
  // "http//host" (colon missing) would otherwise become the host "http".
  if (scheme === undefined && SCHEME_MISSING_COLON.test(trimmed)) return failure({ kind: 'invalid' });

  // The part after "scheme:" (and its slashes) must start with a host. Without this check the
  // URL parser would read "/groups" or "https:///groups" as the host "groups".
  const authority = scheme === undefined ? trimmed : trimmed.slice(scheme.length + 1).replace(/^[/\\]{2}/, '');
  if (authority === '' || /^[/\\?#]/.test(authority)) return failure({ kind: 'invalid' });

  let url: URL;
  try {
    url = new URL(scheme === undefined ? `https://${trimmed}` : trimmed);
  } catch {
    return failure({ kind: 'invalid' });
  }
  if (url.hostname === '') return failure({ kind: 'invalid' });

  // For http(s) the origin is exactly scheme://host[:port], with default ports omitted.
  return { ok: true, url: url.origin };
}

/** The scheme the input starts with, if any. `host:8080` is a host and port, not a scheme. */
function explicitScheme(input: string): string | undefined {
  const match = SCHEME.exec(input);
  if (match?.[1] === undefined) return undefined;
  if (PORT_AFTER_COLON.test(input.slice(match[0].length))) return undefined;
  return match[1].toLowerCase();
}

function failure(error: ServerUrlError): NormalizeServerUrlResult {
  return { ok: false, error };
}
