// @vitest-environment jsdom
// Posting waits for uploads: Post pressed while attachments upload holds the post, says so once,
// and sends it by itself when the last one finishes. A failed upload ends the wait.

import { act, cleanup, renderHook } from '@testing-library/react';
import { useEffect, useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UPLOAD_WAIT_MESSAGE, useUploadWait, type UploadWaitOptions } from './useUploadWait';

afterEach(cleanup);

function setup(initial: Partial<UploadWaitOptions> = {}) {
  const announce = vi.fn();
  const sent: string[] = [];
  let props: UploadWaitOptions = { uploadsLeft: 0, uploadFailed: false, send: () => sent.push('as pressed'), announce, ...initial };
  const hook = renderHook((current: UploadWaitOptions) => useUploadWait(current), { initialProps: props });
  const update = (next: Partial<UploadWaitOptions>) => {
    props = { ...props, ...next };
    hook.rerender(props);
  };
  const press = () => {
    let ready = false;
    act(() => {
      ready = hook.result.current.readyToSend();
    });
    return ready;
  };
  return { hook, announce, sent, update, press };
}

describe('useUploadWait', () => {
  it('lets the post go straight away when nothing is uploading', () => {
    const { hook, announce, press } = setup();
    expect(press()).toBe(true);
    expect(hook.result.current.waiting).toBe(false);
    expect(announce).not.toHaveBeenCalled();
  });

  it('holds the post while uploads run, says so once, and sends it when the last one finishes', () => {
    const { hook, announce, sent, update, press } = setup({ uploadsLeft: 2 });
    expect(press()).toBe(false);
    expect(press()).toBe(false);
    expect(hook.result.current.waiting).toBe(true);
    expect(announce.mock.calls).toEqual([[UPLOAD_WAIT_MESSAGE]]);
    expect(UPLOAD_WAIT_MESSAGE).toBe('Your post will be sent once the uploads finish.');

    update({ uploadsLeft: 1 });
    expect(sent).toEqual([]);
    update({ uploadsLeft: 0 });
    expect(sent).toEqual(['as pressed']);
    expect(hook.result.current.waiting).toBe(false);
  });

  it('sends the post as it is once the uploads have finished, not as it was when Post was pressed', () => {
    const { sent, update, press } = setup({ uploadsLeft: 1 });
    press();
    update({ uploadsLeft: 0, send: () => sent.push('with every upload') });
    expect(sent).toEqual(['with every upload']);
  });

  it('works with a send that catches up after this hook’s effects, as the composer’s does', () => {
    // The composer hands over () => sendLatest.current() and updates sendLatest in an effect of its
    // own, which runs after this hook's: the post must still go with the upload that just finished.
    const sent: string[] = [];
    function useComposer({ uploadsLeft, draft }: { uploadsLeft: number; draft: string }) {
      const sendLatest = useRef(() => undefined as void);
      const wait = useUploadWait({ uploadsLeft, uploadFailed: false, send: () => sendLatest.current(), announce: () => undefined });
      const send = () => {
        if (wait.readyToSend()) sent.push(draft);
      };
      useEffect(() => {
        sendLatest.current = send;
      });
      return send;
    }
    const hook = renderHook((props: { uploadsLeft: number; draft: string }) => useComposer(props), { initialProps: { uploadsLeft: 1, draft: 'text only' } });
    act(() => hook.result.current());
    hook.rerender({ uploadsLeft: 0, draft: 'text and photo' });
    expect(sent).toEqual(['text and photo']);
  });

  it('stops waiting, without sending, when an upload fails', () => {
    const { hook, sent, update, press } = setup({ uploadsLeft: 2 });
    press();
    update({ uploadsLeft: 1, uploadFailed: true });
    expect(hook.result.current.waiting).toBe(false);
    update({ uploadsLeft: 0, uploadFailed: false });
    expect(sent).toEqual([]);
  });

  it('stops waiting when the post can’t be sent after all', () => {
    const { hook, sent, update, press } = setup({ uploadsLeft: 1 });
    press();
    act(() => hook.result.current.stop());
    expect(hook.result.current.waiting).toBe(false);
    update({ uploadsLeft: 0 });
    expect(sent).toEqual([]);
  });
});
