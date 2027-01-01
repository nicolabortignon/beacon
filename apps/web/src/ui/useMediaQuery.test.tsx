import {renderHook} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {setScreenWidth} from '../test/screenWidth';
import {useMediaQuery} from './useMediaQuery';

const WIDE = '(min-width: 48rem)';

describe('useMediaQuery', () => {
  it('answers whether the query matches on the first render', () => {
    setScreenWidth(1024);
    expect(renderHook(() => useMediaQuery(WIDE, false)).result.current).toBe(true);
  });

  it('follows the screen as it changes', () => {
    const screen = setScreenWidth(1024);
    const {result} = renderHook(() => useMediaQuery(WIDE, false));

    screen.resize(375);
    expect(result.current).toBe(false);

    screen.resize(800);
    expect(result.current).toBe(true);
  });

  it('gives the fallback where the browser has no matchMedia', () => {
    vi.stubGlobal('matchMedia', undefined);

    expect(renderHook(() => useMediaQuery(WIDE, true)).result.current).toBe(true);
    expect(renderHook(() => useMediaQuery(WIDE, false)).result.current).toBe(false);
  });
});
