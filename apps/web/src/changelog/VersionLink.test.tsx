import {screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {renderComponent} from '../test/renderComponent';
import {appVersion} from './version';
import {VersionLink} from './VersionLink';

describe('VersionLink', () => {
  it("shows the running version and leads to What's new, which screen readers hear", async () => {
    const {user} = renderComponent(<VersionLink />);

    const link = screen.getByRole('link', {name: `Beacon ${appVersion}, what's new`});
    expect(link.textContent).toBe(`Beacon ${appVersion}`);
    expect(link.getAttribute('href')).toBe('/changelog');
    await user.tab();
    expect(document.activeElement).toBe(link);
  });
});
