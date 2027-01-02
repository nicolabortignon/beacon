import {screen, waitFor} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {renderApp} from '../test/renderApp';

const homePage = vi.hoisted(() => ({broken: false}));

// A home page that throws while `broken` is set, standing in for any page that fails to render.
vi.mock('./home', () => ({
  HomePage: () => {
    if (homePage.broken) throw new Error('The feed failed to render');
    return <h1>Home</h1>;
  }
}));

afterEach(() => {
  homePage.broken = false;
});

describe('route error page', () => {
  it('replaces a failing page inside the app frame, and Try again shows it once it works', async () => {
    // React and the router report the error to the console; that's expected here.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    homePage.broken = true;
    const {user} = renderApp('/');

    expect(
      await screen.findByRole('heading', {level: 1, name: 'Something went wrong'})
    ).toBeDefined();
    expect(screen.getByRole('navigation', {name: 'Main'})).toBeDefined();
    await waitFor(() => expect(document.title).toBe('Something went wrong · Northwind'));

    homePage.broken = false;
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(await screen.findByRole('heading', {name: 'Home'})).toBeDefined();
    expect(screen.queryByRole('heading', {name: 'Something went wrong'})).toBeNull();
  });
});
