// Checks that an address points at a running Beacon server, via GET /api/health.
// Contract: 200 {"status":"ok","name":"Beacon","version":"…","commit":"…","startedAt":"…"}.

export interface ServerHealth {
  readonly status: 'ok';
  readonly name: 'Beacon';
  readonly version: string;
  readonly commit: string;
  readonly startedAt: string;
}

export type ServerCheckError =
  /** No answer within the time limit. */
  | { readonly kind: 'timeout' }
  /** The request failed: wrong address, offline, DNS or TLS failure, or blocked by the OS. */
  | { readonly kind: 'unreachable' }
  /** Something answered with a server error (5xx), e.g. a proxy in front of a stopped server. */
  | { readonly kind: 'unavailable'; readonly status: number }
  /** Something answered, but not with Beacon's health response. */
  | { readonly kind: 'not-beacon'; readonly status: number };

export type ServerCheckResult =
  | { readonly ok: true; readonly health: ServerHealth }
  | { readonly ok: false; readonly error: ServerCheckError };

/** The subset of `fetch` this module needs, so tests and other runtimes can provide one. */
export type FetchLike = (
  url: string,
  init: { readonly signal: AbortSignal; readonly headers: Readonly<Record<string, string>> },
) => Promise<{ readonly ok: boolean; readonly status: number; json(): Promise<unknown> }>;

export interface CheckServerOptions {
  readonly fetch?: FetchLike;
  /** Defaults to 10 seconds. */
  readonly timeoutMs?: number;
}

export const SERVER_CHECK_TIMEOUT_MS = 10_000;

/** Returns the health payload when `body` is Beacon's health response, otherwise `null`. */
export function parseServerHealth(body: unknown): ServerHealth | null {
  if (typeof body !== 'object' || body === null) return null;
  const { status, name, version, commit, startedAt } = body as Record<string, unknown>;
  if (status !== 'ok' || name !== 'Beacon') return null;
  if (typeof version !== 'string' || version === '') return null;
  if (typeof commit !== 'string' || typeof startedAt !== 'string') return null;
  return { status, name, version, commit, startedAt };
}

/**
 * Requests `<baseUrl>/api/health`. `baseUrl` should come from `normalizeServerUrl`.
 * Never throws: every failure is returned as a typed error.
 */
export async function checkServer(baseUrl: string, options: CheckServerOptions = {}): Promise<ServerCheckResult> {
  const fetchImpl: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? SERVER_CHECK_TIMEOUT_MS);

  try {
    let response: Awaited<ReturnType<FetchLike>>;
    try {
      response = await fetchImpl(`${baseUrl}/api/health`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
    } catch {
      return failure(timedOut ? { kind: 'timeout' } : { kind: 'unreachable' });
    }

    if (response.status >= 500) return failure({ kind: 'unavailable', status: response.status });
    if (!response.ok) return failure({ kind: 'not-beacon', status: response.status });

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return failure(timedOut ? { kind: 'timeout' } : { kind: 'not-beacon', status: response.status });
    }
    const health = parseServerHealth(body);
    return health === null ? failure({ kind: 'not-beacon', status: response.status }) : { ok: true, health };
  } finally {
    clearTimeout(timer);
  }
}

function failure(error: ServerCheckError): ServerCheckResult {
  return { ok: false, error };
}
