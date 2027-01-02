import {orgLogo, type SetupStatus} from '@beacon/core';
import {act, fireEvent, screen, waitFor} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {setupQueryKey} from '../lib/session';
import {renderComponent} from '../test/renderComponent';
import {OrgBrand} from './OrgBrand';

const LOGO = orgLogo('0190a5d2-0000-7000-8000-00000000a001');

/** The brand mark. It's decorative (`alt=""`), so it has no role to find it by. */
function markIn(container: HTMLElement): HTMLImageElement | null {
  return container.querySelector('img');
}

describe('OrgBrand', () => {
  it("shows Beacon's wordmark, not the organisation's name, once it has no logo", async () => {
    const {container, queryClient} = renderComponent(<OrgBrand />, {
      orgName: 'Example Ltd',
      orgLogo: LOGO
    });
    await screen.findByText('Example Ltd');

    // As the admin page does once the logo is removed.
    act(() => {
      queryClient.setQueryData<SetupStatus>(setupQueryKey, {
        needsSetup: false,
        orgName: 'Example Ltd',
        orgLogo: null
      });
    });

    expect(await screen.findByText('Beacon')).toBeDefined();
    expect(screen.queryByText('Example Ltd')).toBeNull();
    expect(markIn(container)).toBeNull();
  });

  it("shows the logo as a 32px mark beside the organisation's name", async () => {
    const {container} = renderComponent(<OrgBrand />, {orgName: 'Example Ltd', orgLogo: LOGO});

    const name = await screen.findByText('Example Ltd');
    // A long name is cut short in the header; its full text stays available.
    expect(name.getAttribute('title')).toBe('Example Ltd');
    const mark = markIn(container);
    expect(mark?.getAttribute('src')).toBe(LOGO.small);
    expect(mark?.getAttribute('srcset')).toBe(`${LOGO.small} 1x, ${LOGO.large} 2x`);
    expect(mark?.getAttribute('width')).toBe('32');
    expect(mark?.getAttribute('height')).toBe('32');
    // Decorative: the name beside it says whose logo it is.
    expect(mark?.getAttribute('alt')).toBe('');
    expect(screen.queryByText('Beacon')).toBeNull();
  });

  it('shows the mark at 64px in the large size', async () => {
    const {container} = renderComponent(<OrgBrand size="L" />, {
      orgName: 'Example Ltd',
      orgLogo: LOGO
    });

    expect(await screen.findByText('Example Ltd')).toBeDefined();
    const mark = markIn(container);
    expect(mark?.getAttribute('srcset')).toBe(`${LOGO.small} 1x, ${LOGO.large} 2x`);
    expect(mark?.getAttribute('width')).toBe('64');
    expect(mark?.getAttribute('height')).toBe('64');
  });

  it('drops a logo that fails to load, and keeps the name', async () => {
    const {container} = renderComponent(<OrgBrand />, {orgName: 'Example Ltd', orgLogo: LOGO});
    await screen.findByText('Example Ltd');

    fireEvent.error(markIn(container) as HTMLImageElement);

    expect(markIn(container)).toBeNull();
    expect(screen.getByText('Example Ltd')).toBeDefined();
  });

  it('tries a new logo after one that failed to load', async () => {
    const {container, queryClient} = renderComponent(<OrgBrand />, {
      orgName: 'Example Ltd',
      orgLogo: LOGO
    });
    await screen.findByText('Example Ltd');
    fireEvent.error(markIn(container) as HTMLImageElement);

    // As the admin page does once a new logo is saved.
    const next = orgLogo('0190a5d2-0000-7000-8000-00000000a002');
    act(() => {
      queryClient.setQueryData<SetupStatus>(setupQueryKey, {
        needsSetup: false,
        orgName: 'Example Ltd',
        orgLogo: next
      });
    });

    await waitFor(() => expect(markIn(container)?.getAttribute('src')).toBe(next.small));
  });
});
