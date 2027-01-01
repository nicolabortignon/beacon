import {vi} from 'vitest';

/** An upload the app started, as the mock XMLHttpRequest saw it, with controls to settle it. */
export interface MockXhrRequest {
  method: string;
  url: string;
  /** Request headers, by lower-case name. */
  headers: Record<string, string>;
  /** The multipart body, once sent. */
  body: FormData | null;
  /** The `file` part of the body. */
  readonly file: File | null;
  /** Whether the app aborted it. */
  aborted: boolean;
  /** Whether it has been answered, failed or aborted. */
  settled: boolean;
  /** Reports that `loaded` of `total` bytes have gone. */
  progress(loaded: number, total: number): void;
  /** Answers with `status` and a JSON body. */
  respond(status: number, body?: unknown, headers?: Record<string, string>): void;
  /** Fails as a lost connection does. */
  fail(): void;
}

type Handler = ((event: ProgressEvent) => void) | null;

/**
 * Replaces XMLHttpRequest (which uploads use, for their progress) with one a test drives:
 * each request waits until the test answers it, reports progress, fails it or the app aborts it.
 */
export function mockXhr() {
  const requests: MockXhrRequest[] = [];

  class MockXMLHttpRequest {
    status = 0;
    readyState = 0;
    responseText = '';
    responseType = '';
    upload: {onprogress: Handler} = {onprogress: null};
    onload: Handler = null;
    onerror: Handler = null;
    onabort: Handler = null;
    private responseHeaders: Record<string, string> = {};
    private request: MockXhrRequest | null = null;

    open(method: string, url: string) {
      const xhr = this;
      this.readyState = 1;
      this.request = {
        method,
        url,
        headers: {},
        body: null,
        get file() {
          const part = this.body?.get('file');
          return part instanceof File ? part : null;
        },
        aborted: false,
        settled: false,
        progress(loaded, total) {
          xhr.upload.onprogress?.(
            new ProgressEvent('progress', {lengthComputable: true, loaded, total})
          );
        },
        respond(status, body, headers = {}) {
          if (this.settled) throw new Error('This request has already settled.');
          this.settled = true;
          xhr.status = status;
          xhr.readyState = 4;
          xhr.responseText = body === undefined ? '' : JSON.stringify(body);
          xhr.responseHeaders = Object.fromEntries(
            Object.entries({'content-type': 'application/json', ...headers}).map(
              ([name, value]) => [name.toLowerCase(), value]
            )
          );
          xhr.onload?.(new ProgressEvent('load'));
        },
        fail() {
          if (this.settled) throw new Error('This request has already settled.');
          this.settled = true;
          xhr.readyState = 4;
          xhr.onerror?.(new ProgressEvent('error'));
        }
      };
    }

    setRequestHeader(name: string, value: string) {
      if (!this.request) throw new Error('setRequestHeader before open');
      this.request.headers[name.toLowerCase()] = value;
    }

    getResponseHeader(name: string): string | null {
      return this.responseHeaders[name.toLowerCase()] ?? null;
    }

    send(body: FormData | null = null) {
      if (!this.request) throw new Error('send before open');
      this.request.body = body;
      requests.push(this.request);
    }

    abort() {
      const request = this.request;
      if (!request || request.settled) return;
      request.settled = true;
      request.aborted = true;
      this.readyState = 4;
      this.onabort?.(new ProgressEvent('abort'));
    }
  }

  vi.stubGlobal('XMLHttpRequest', MockXMLHttpRequest);

  return {
    requests,
    /** The most recent request; fails the test if there is none. */
    latest(): MockXhrRequest {
      const request = requests.at(-1);
      if (!request) throw new Error('No upload has started.');
      return request;
    },
    /** Requests that haven't been answered, failed or aborted, oldest first. */
    pending(): MockXhrRequest[] {
      return requests.filter(request => !request.settled);
    }
  };
}

export type MockXhr = ReturnType<typeof mockXhr>;
