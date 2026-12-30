import { describe, expect, it } from 'vitest';
import { initialSessionState, sessionReducer, type SessionState } from './sessionState';

const signedInTo = (url: string): SessionState => ({ ready: true, server: { url, version: '0.0.1' }, signedIn: true });

describe('sessionReducer', () => {
  it('becomes ready with the stored server, signed out', () => {
    expect(sessionReducer(initialSessionState, { type: 'loaded', url: 'http://192.168.1.103:8100' })).toEqual({
      ready: true,
      server: { url: 'http://192.168.1.103:8100' },
      signedIn: false,
    });
    expect(sessionReducer(initialSessionState, { type: 'loaded', url: null })).toEqual({ ready: true, server: null, signedIn: false });
  });

  it('signs out when connecting to a different server', () => {
    const next = sessionReducer(signedInTo('https://a.example.com'), {
      type: 'connected',
      server: { url: 'https://b.example.com', version: '0.0.2' },
    });
    expect(next).toEqual({ ready: true, server: { url: 'https://b.example.com', version: '0.0.2' }, signedIn: false });
  });

  it('keeps the session when reconnecting to the same server', () => {
    const next = sessionReducer(signedInTo('https://a.example.com'), {
      type: 'connected',
      server: { url: 'https://a.example.com', version: '0.0.2' },
    });
    expect(next).toEqual({ ready: true, server: { url: 'https://a.example.com', version: '0.0.2' }, signedIn: true });
  });

  it('only signs in when a server is connected', () => {
    const ready = sessionReducer(initialSessionState, { type: 'loaded', url: null });
    expect(sessionReducer(ready, { type: 'signed-in' }).signedIn).toBe(false);
    const connected = sessionReducer(ready, { type: 'connected', server: { url: 'https://a.example.com' } });
    expect(sessionReducer(connected, { type: 'signed-in' }).signedIn).toBe(true);
    expect(sessionReducer(signedInTo('https://a.example.com'), { type: 'signed-out' }).signedIn).toBe(false);
  });

  it('does not let a late storage read replace a server connected meanwhile', () => {
    const connected = sessionReducer(initialSessionState, { type: 'connected', server: { url: 'https://a.example.com' } });
    expect(sessionReducer(connected, { type: 'loaded', url: 'https://old.example.com' }).server).toEqual({ url: 'https://a.example.com' });
  });
});
