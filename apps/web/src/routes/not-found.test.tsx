import {screen, waitFor} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {renderApp} from '../test/renderApp';

describe('not-found page', () => {
  it('says the page does not exist and links back to Home', async () => {
    renderApp('/no-such-page');

    expect(await screen.findByRole('heading', {level: 1, name: 'Page not found'})).toBeDefined();
    expect(screen.getByRole('link', {name: 'Go to Home'}).getAttribute('href')).toBe('/');
    expect(
      screen.getByText(
        'This page doesn’t exist or has moved. Check the address, or start again from Home.'
      )
    ).toBeDefined();
    await waitFor(() => expect(document.title).toBe('Page not found · Northwind'));
  });

  it('keeps the app navigation available', async () => {
    renderApp('/no-such-page');

    await screen.findByRole('heading', {name: 'Page not found'});
    expect(screen.getByRole('navigation', {name: 'Main'})).toBeDefined();
  });
});
