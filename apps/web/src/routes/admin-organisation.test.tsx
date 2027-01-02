import {type Organisation, type OrgLogo, type Upload, orgLogo} from '@beacon/core';
import {Button} from '@react-spectrum/s2';
import {fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {closeAllToasts} from '../lib/toast';
import {ORG_NAME, admin, owner} from '../test/fixtures';
import {type MockRoutes, json, noContent, problem} from '../test/mockApi';
import {type MockXhr, mockXhr} from '../test/mockXhr';
import {renderApp} from '../test/renderApp';

const LOGO = orgLogo('0192f1e4-7c3a-7d2e-9b10-3f6e8a1c2d4b');
const NEW_LOGO = orgLogo('0192f1e4-7c3a-7d2e-9b10-3f6e8a1c2d4c');

/** The answer to `POST /uploads` for an image of `width` × `height`. */
function uploaded(width: number, height: number, kind: Upload['kind'] = 'image'): Upload {
  const id = '0192f1e4-0000-7000-8000-000000000001';
  return {
    id,
    kind,
    name: 'logo.png',
    contentType: kind === 'image' ? 'image/png' : 'image/svg+xml',
    size: 1234,
    width: kind === 'image' ? width : null,
    height: kind === 'image' ? height : null,
    animated: false,
    placeholder: null,
    altText: '',
    urls: {
      full: `/api/v1/media/${id}/full`,
      large: kind === 'image' ? `/api/v1/media/${id}/large` : null,
      thumb: kind === 'image' ? `/api/v1/media/${id}/thumb` : null
    }
  };
}

/** An organisation whose name and logo change as the page asks. */
function organisationRoutes(logo: OrgLogo | null = null) {
  const state: Organisation = {name: ORG_NAME, logo};
  const routes: MockRoutes = {
    'GET /api/v1/setup': () => json({needsSetup: false, orgName: state.name, orgLogo: state.logo}),
    'PATCH /api/v1/admin/organisation': ({body}) => {
      state.name = (body as {name: string}).name.trim();
      return json(state);
    },
    'PUT /api/v1/admin/organisation/logo': () => {
      state.logo = NEW_LOGO;
      return json(state);
    },
    'DELETE /api/v1/admin/organisation/logo': () => {
      state.logo = null;
      return json(state);
    },
    'DELETE /api/v1/uploads/:id': () => noContent()
  };
  return {state, routes};
}

function renderOrganisation({
  logo = null,
  routes = {},
  user = owner
}: {logo?: OrgLogo | null; routes?: MockRoutes; user?: typeof owner} = {}) {
  const server = organisationRoutes(logo);
  const rendered = renderApp('/admin/organisation', {
    user,
    routes: {...server.routes, ...routes}
  });
  return {...rendered, server};
}

/** The classes an S2 accent button has and a secondary one hasn't: what makes it accent. */
function accentOnlyClasses(): string[] {
  const classesOf = (variant: 'accent' | 'secondary') => {
    const {getByRole, unmount} = render(<Button variant={variant}>Reference</Button>);
    const classes = [...getByRole('button', {name: 'Reference'}).classList];
    unmount();
    return classes;
  };
  const secondary = new Set(classesOf('secondary'));
  return classesOf('accent').filter(name => !secondary.has(name));
}

/** The page's file picker, once the page is there. */
async function filePicker(): Promise<HTMLInputElement> {
  await screen.findByRole('button', {name: 'Choose image'});
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error('no file picker');
  return input;
}

function png(name = 'logo.png'): File {
  return new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], name, {type: 'image/png'});
}

describe('admin: organisation', () => {
  let xhr: MockXhr;
  beforeEach(() => {
    closeAllToasts();
    xhr = mockXhr();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is an Admin tab for owners and admins', async () => {
    renderOrganisation({user: admin});

    expect(await screen.findByRole('heading', {level: 1, name: 'Organisation'})).toBeDefined();
    expect(screen.getByRole('tab', {name: 'Organisation'}).getAttribute('aria-selected')).toBe(
      'true'
    );
    // One accent button per view (playbook rule 2): Save, not Choose image.
    const accent = accentOnlyClasses();
    const save = screen.getByRole('button', {name: 'Save'});
    const choose = await screen.findByRole('button', {name: 'Choose image'});
    expect(accent.length).toBeGreaterThan(0);
    expect(accent.every(name => save.classList.contains(name))).toBe(true);
    expect(accent.some(name => choose.classList.contains(name))).toBe(false);
  });

  it('renames the organisation and shows the new name everywhere at once', async () => {
    const {user, api, queryClient} = renderOrganisation();

    const field = await screen.findByRole('textbox', {name: 'Organisation name'});
    await waitFor(() => expect((field as HTMLInputElement).value).toBe(ORG_NAME));
    // The server's limit, so a longer name can't be typed in the first place.
    expect(field.getAttribute('maxlength')).toBe('100');
    await user.clear(field);
    await user.type(field, 'Northwind Group ');
    await user.click(screen.getByRole('button', {name: 'Save'}));

    expect(await screen.findByText('Organisation name saved')).toBeDefined();
    const patch = api.requests.find(request => request.method === 'PATCH');
    expect(patch?.body).toEqual({name: 'Northwind Group'});
    expect(queryClient.getQueryData(['setup'])).toMatchObject({orgName: 'Northwind Group'});
    await waitFor(() => expect(document.title).toBe('Organisation · Northwind Group'));
  });

  it('shows the server’s reason on the name field and moves focus there', async () => {
    const {user} = renderOrganisation({
      routes: {
        'PATCH /api/v1/admin/organisation': () =>
          problem(422, 'validation_failed', {
            errors: [{field: 'name', message: 'Remove invisible formatting characters.'}]
          })
      }
    });

    const field = await screen.findByRole('textbox', {name: 'Organisation name'});
    await user.type(field, '!');
    await user.click(screen.getByRole('button', {name: 'Save'}));

    expect(await screen.findByText('Remove invisible formatting characters.')).toBeDefined();
    await waitFor(() => expect(document.activeElement).toBe(field));
  });

  it('shows Beacon’s wordmark in both themes until there’s a logo', async () => {
    renderOrganisation();

    expect(
      await screen.findByText('No logo yet: Beacon’s wordmark shows instead.')
    ).toBeDefined();
    for (const theme of ['Light theme', 'Dark theme']) {
      const preview = screen.getByRole('group', {name: theme});
      expect(within(preview).getByText('Beacon')).toBeDefined();
      expect(within(preview).queryByRole('img')).toBeNull();
    }
    expect(screen.queryByRole('button', {name: 'Remove logo…'})).toBeNull();
  });

  it('uploads an image, makes it the logo and previews both squares in both themes', async () => {
    const {user, api, queryClient} = renderOrganisation();

    await user.upload(await filePicker(), png());
    const upload = xhr.latest();
    expect(upload.url).toMatch(/\/api\/v1\/uploads$/);
    expect(upload.file?.name).toBe('logo.png');
    upload.progress(50, 100);
    expect(
      await screen.findByRole('progressbar', {name: 'Uploading the logo'})
    ).toBeDefined();
    upload.respond(201, uploaded(800, 200));

    expect(await screen.findByText('Logo updated')).toBeDefined();
    const put = api.requests.find(request => request.method === 'PUT');
    expect(put?.body).toEqual({uploadId: uploaded(800, 200).id});
    for (const theme of ['Light theme', 'Dark theme']) {
      const preview = await screen.findByRole('group', {name: theme});
      expect(within(preview).getByRole('img', {name: 'Logo, 96 pixels'}).getAttribute('src')).toBe(
        NEW_LOGO.small
      );
      expect(within(preview).getByRole('img', {name: 'Logo, 192 pixels'}).getAttribute('src')).toBe(
        NEW_LOGO.large
      );
    }
    expect(queryClient.getQueryData(['setup'])).toMatchObject({orgLogo: NEW_LOGO});
  });

  it('refuses files that can’t be logos before and after uploading them', async () => {
    const {api} = renderOrganisation();

    // An SVG never leaves the browser.
    fireEvent.change(await filePicker(), {
      target: {files: [new File(['<svg/>'], 'logo.svg', {type: 'image/svg+xml'})]}
    });
    expect(await screen.findByText('Choose a PNG, JPEG, GIF or WebP image.')).toBeDefined();
    expect(xhr.requests).toHaveLength(0);

    // Too small, by the upload's answer: it's taken back, and nothing is set.
    fireEvent.change(await filePicker(), {target: {files: [png('tiny.png')]}});
    await waitFor(() => expect(xhr.requests).toHaveLength(1));
    xhr.latest().respond(201, uploaded(64, 32));
    expect(
      await screen.findByText(
        'This image is too small for a logo. Use one at least 96 pixels wide or tall.'
      )
    ).toBeDefined();
    await waitFor(() =>
      expect(api.requests.some(request => request.method === 'DELETE')).toBe(true)
    );
    expect(api.requests.some(request => request.method === 'PUT')).toBe(false);
  });

  it('shows the server’s reason when the logo is refused', async () => {
    const {user} = renderOrganisation({
      routes: {
        'PUT /api/v1/admin/organisation/logo': () =>
          problem(422, 'validation_failed', {
            errors: [
              {field: 'uploadId', message: 'This image couldn’t be processed. Try another file.'}
            ]
          })
      }
    });

    await user.upload(await filePicker(), png());
    xhr.latest().respond(201, uploaded(300, 300));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('This image couldn’t be processed. Try another file.');
  });

  it('removes the logo after asking, and the wordmark comes back', async () => {
    const {user} = renderOrganisation({logo: LOGO});

    await user.click(await screen.findByRole('button', {name: 'Remove logo…'}));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Remove the logo?')).toBeDefined();
    await user.click(within(dialog).getByRole('button', {name: 'Remove logo'}));

    expect(await screen.findByText('Logo removed')).toBeDefined();
    expect(
      await screen.findByText('No logo yet: Beacon’s wordmark shows instead.')
    ).toBeDefined();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Choose image'}))
    );
  });
});

/** What the page element says about its width. */
const pageWidth = () =>
  document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth;

describe('admin: organisation’s width', () => {
  beforeEach(() => {
    mockXhr();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps to a form’s width, the name and the logo in one column', async () => {
    renderOrganisation();

    await screen.findByRole('textbox', {name: 'Organisation name'});
    expect(pageWidth()).toBe('form');
    expect(screen.getByRole('heading', {level: 2, name: 'Logo'})).toBeDefined();
  });
});
