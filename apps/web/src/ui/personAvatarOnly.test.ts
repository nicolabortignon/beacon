import {describe, expect, it} from 'vitest';

// Canopus: a person is drawn by `PersonAvatar` everywhere, so their photo shows wherever their
// initials did. Nothing else may draw `Initials` (its fallback) on its own.

/** Whether `source` imports the `Initials` module (`app/Initials`), by any relative path. */
function importsInitials(source: string): boolean {
  return /\bfrom\s+['"](?:\.{1,2}\/)+(?:app\/)?Initials['"]/.test(source);
}

// Every source file in the web app, as text, keyed by its path from this folder: "../app/AppShell.tsx",
// or "./PersonAvatar.tsx" for this folder's own.
const sources = import.meta.glob<string>(
  ['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}', '!../**/generated/**'],
  {query: '?raw', import: 'default', eager: true}
);

describe('importsInitials', () => {
  it('spots an import of Initials from anywhere, and nothing else', () => {
    expect(importsInitials("import {Initials} from '../app/Initials';")).toBe(true);
    expect(importsInitials("import {Initials} from '../../app/Initials';")).toBe(true);
    expect(importsInitials("import {Initials, initialsOf} from './Initials';")).toBe(true);
    expect(importsInitials("import {type InitialsSize} from \"../app/Initials\";")).toBe(true);
    expect(importsInitials("import {PersonAvatar} from '../ui/PersonAvatar';")).toBe(false);
    expect(importsInitials("import {initialsHueFor} from '@beacon/tokens';")).toBe(false);
  });
});

describe('people in the web app', () => {
  it('are drawn by PersonAvatar alone: nothing else imports Initials', () => {
    const files = Object.entries(sources);
    expect(files.length).toBeGreaterThan(100);
    const importers = files
      .filter(([, source]) => importsInitials(source))
      .map(([path]) => (path.startsWith('./') ? `ui/${path.slice(2)}` : path.replace('../', '')));
    expect(importers).toEqual(['ui/PersonAvatar.tsx']);
  });
});
