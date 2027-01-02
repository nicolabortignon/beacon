import type {ProfileUpdate, Upload, User} from '@beacon/core';
import {fireEvent, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {closeAllToasts} from '../lib/toast';
import {member} from '../test/fixtures';
import {
  json,
  type MockRoutes,
  NEXT_PHOTO,
  noContent,
  personPhoto,
  problem,
  withPhoto
} from '../test/mockApi';
import {type MockXhr, mockXhr} from '../test/mockXhr';
import {renderApp} from '../test/renderApp';

function renderProfileSettings(routes: MockRoutes = {}) {
  return renderApp('/settings/profile', {user: member, routes});
}

const field = (name: string) => screen.getByRole<HTMLInputElement>('textbox', {name});

describe('profile settings', () => {
  it('starts from your saved details, inside the settings navigation', async () => {
    renderProfileSettings();

    expect(await screen.findByRole('heading', {level: 1, name: 'Edit profile'})).toBeDefined();
    expect(field('Name').value).toBe('Theo Mensah');
    expect(field('Job title').value).toBe('Software Engineer');
    expect(field('Department').value).toBe('Engineering');
    expect(field('Location').value).toBe('');
    const settingsNav = screen.getByRole('navigation', {name: 'Settings'});
    const profileLink = within(settingsNav).getByRole('link', {name: 'Profile'});
    expect(profileLink.getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', {name: 'View your profile'}).getAttribute('href')).toBe(
      `/people/${member.id}`
    );
    await waitFor(() => expect(document.title).toBe('Edit profile · Northwind'));
  });

  it('saves only what changed, sends cleared fields as empty, and updates your name everywhere', async () => {
    const {user, api} = renderProfileSettings({
      'PATCH /api/v1/users/me': ({body}) => json({...member, ...(body as ProfileUpdate)})
    });
    await screen.findByRole('heading', {name: 'Edit profile'});

    await user.clear(field('Name'));
    await user.type(field('Name'), 'Theo A. Mensah');
    await user.clear(field('Department'));
    await user.type(field('Location'), ' Manchester ');
    await user.click(screen.getByRole('button', {name: 'Save changes'}));

    expect(await screen.findByText('Profile saved.')).toBeDefined();
    const [patch] = api.calls('PATCH /api/v1/users/me');
    expect(patch?.body).toEqual({
      displayName: 'Theo A. Mensah',
      department: null,
      location: 'Manchester'
    });
    expect(patch?.headers.get('X-Beacon-Client')).toBe('web');

    await user.click(screen.getByRole('button', {name: 'Account'}));
    const menu = await screen.findByRole('menu');
    expect(await within(menu).findByText('Theo A. Mensah')).toBeDefined();
  });

  it('shows the server’s field errors on their fields and focuses the first', async () => {
    const {user} = renderProfileSettings({
      'PATCH /api/v1/users/me': () =>
        problem(422, 'validation_failed', {
          errors: [
            {field: 'jobTitle', message: 'Keep your job title under 100 characters.'},
            {field: 'bio', message: 'Keep your bio under 1,000 characters.'}
          ]
        })
    });
    await screen.findByRole('heading', {name: 'Edit profile'});

    await user.type(field('Job title'), ' and Tea Lead');
    await user.click(screen.getByRole('button', {name: 'Save changes'}));

    expect(await screen.findByText('Keep your job title under 100 characters.')).toBeDefined();
    expect(screen.getByText('Keep your bio under 1,000 characters.')).toBeDefined();
    await waitFor(() => expect(document.activeElement).toBe(field('Job title')));
  });

  it('still says something when the server rejects a detail the form doesn’t show', async () => {
    const {user} = renderProfileSettings({
      'PATCH /api/v1/users/me': () =>
        problem(422, 'validation_failed', {errors: [{field: 'managerId', message: 'Not allowed.'}]})
    });
    await screen.findByRole('heading', {name: 'Edit profile'});

    await user.type(field('Pronouns'), 'he/him');
    await user.click(screen.getByRole('button', {name: 'Save changes'}));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Your profile wasn’t saved. Some details weren’t accepted. Check them and try again.'
    );
  });

  it('asks for a name before saving', async () => {
    const {user, api} = renderProfileSettings();
    await screen.findByRole('heading', {name: 'Edit profile'});

    await user.clear(field('Name'));
    await user.click(screen.getByRole('button', {name: 'Save changes'}));

    expect(await screen.findByText('Enter your name.')).toBeDefined();
    expect(api.calls('PATCH /api/v1/users/me')).toHaveLength(0);
  });

  it('says when the profile could not be saved', async () => {
    const {user} = renderProfileSettings({
      'PATCH /api/v1/users/me': () => new Response('Bad gateway', {status: 502})
    });
    await screen.findByRole('heading', {name: 'Edit profile'});

    await user.type(field('Pronouns'), 'he/him');
    await user.click(screen.getByRole('button', {name: 'Save changes'}));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Your profile wasn’t saved. Beacon ran into a problem.'
    );
  });
});

describe('profile settings: your photo', () => {
  let xhr: MockXhr;
  beforeEach(() => {
    closeAllToasts();
    xhr = mockXhr();
  });
  afterEach(() => vi.unstubAllGlobals());

  function renderPhotoSettings({you = member, routes = {}}: {you?: User; routes?: MockRoutes} = {}) {
    return renderApp('/settings/profile', {
      user: you,
      routes: {'DELETE /api/v1/uploads/:id': () => noContent(), ...routes}
    });
  }

  /** The section's file picker, once the page is there. */
  async function filePicker(): Promise<HTMLInputElement> {
    await screen.findByRole('heading', {level: 2, name: 'Profile photo'});
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error('no file picker');
    return input;
  }

  function jpeg(name = 'me.jpg', size?: number): File {
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], name, {type: 'image/jpeg'});
    if (size !== undefined) Object.defineProperty(file, 'size', {value: size});
    return file;
  }

  /** The answer to `POST /uploads` for an image of `width` × `height`. */
  function uploaded(width: number, height: number): Upload {
    const id = '0192f1e4-0000-7000-8000-000000000001';
    return {
      id,
      kind: 'image',
      name: 'me.jpg',
      contentType: 'image/jpeg',
      size: 1234,
      width,
      height,
      animated: false,
      placeholder: null,
      altText: '',
      urls: {
        full: `/api/v1/media/${id}/full`,
        large: `/api/v1/media/${id}/large`,
        thumb: `/api/v1/media/${id}/thumb`
      }
    };
  }

  const section = () =>
    screen.getByRole('heading', {level: 2, name: 'Profile photo'}).closest('section') as HTMLElement;
  const accountButton = () => screen.getByRole('button', {name: 'Account'});

  /** Drags `file` from the desktop and drops it on the section's drop zone. */
  function dropPhoto(file: File) {
    const target = within(section()).getByText('Drag and drop your photo');
    const dataTransfer = {
      types: ['Files'],
      items: [{kind: 'file', type: file.type, getAsFile: () => file}],
      files: [file],
      getData: () => '',
      dropEffect: 'none',
      effectAllowed: 'all'
    };
    fireEvent.dragEnter(target, {dataTransfer});
    fireEvent.dragOver(target, {dataTransfer});
    fireEvent.drop(target, {dataTransfer});
  }

  it('shows your initials, what a photo can be, and Upload photo, above your details', async () => {
    renderPhotoSettings();

    await filePicker();
    expect(within(section()).getByText('TM')).toBeDefined();
    expect(
      within(section()).getByText(
        'JPEG, PNG, GIF or WebP, at least 128 pixels square, up to 20 MB. Photos are cropped to a square from the centre.'
      )
    ).toBeDefined();
    expect(within(section()).getByRole('button', {name: 'Upload photo'})).toBeDefined();
    expect(within(section()).queryByRole('button', {name: 'Remove photo…'})).toBeNull();
    // Only the photo types are offered.
    expect((await filePicker()).getAttribute('accept')).toBe(
      'image/jpeg,image/png,image/gif,image/webp'
    );
    // Above the form's fields.
    expect(
      section().compareDocumentPosition(field('Name')) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('uploads a photo, makes it yours, and shows it at once, the header included', async () => {
    const {user, api} = renderPhotoSettings();

    await user.upload(await filePicker(), jpeg());
    const upload = xhr.latest();
    expect(upload.url).toMatch(/\/api\/v1\/uploads$/);
    expect(upload.file?.name).toBe('me.jpg');
    upload.progress(40, 100);
    const progress = await screen.findByRole('progressbar', {name: 'Uploading your photo'});
    expect(progress.getAttribute('aria-valuenow')).toBe('40');
    // The button stays pending until the photo is set.
    expect(
      within(section()).getByRole('button', {name: 'Upload photo'}).getAttribute('data-pending')
    ).toBe('true');
    upload.respond(201, uploaded(800, 600));

    expect(await screen.findByText('Photo updated')).toBeDefined();
    expect(api.calls('PUT /api/v1/users/me/photo')[0]?.body).toEqual({
      uploadId: uploaded(800, 600).id
    });
    await waitFor(() =>
      expect(accountButton().querySelector('img')?.getAttribute('src')).toBe(NEXT_PHOTO.thumb)
    );
    expect(section().querySelector('img')?.getAttribute('src')).toBe(NEXT_PHOTO.large);
    expect(within(section()).getByRole('button', {name: 'Change photo'})).toBeDefined();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('starts nothing else while a photo goes up: no other file, drop or removal', async () => {
    const {user, api} = renderPhotoSettings({you: withPhoto(member, 1)});

    fireEvent.change(await filePicker(), {target: {files: [jpeg('first.jpg')]}});
    await waitFor(() => expect(xhr.requests).toHaveLength(1));
    // Another photo, chosen or dropped while the first is still going up, is ignored…
    fireEvent.change(await filePicker(), {target: {files: [jpeg('second.jpg')]}});
    dropPhoto(jpeg('dropped.jpg'));
    // …and Remove photo… waits for it.
    const removeButton = within(section()).getByRole('button', {name: 'Remove photo…'});
    await waitFor(() => expect(removeButton.hasAttribute('disabled')).toBe(true));
    await user.click(removeButton);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(xhr.requests).toHaveLength(1);

    xhr.latest().respond(201, uploaded(800, 600));
    expect(await screen.findByText('Photo updated')).toBeDefined();
    expect(api.calls('PUT /api/v1/users/me/photo')).toHaveLength(1);
    expect(api.calls('DELETE /api/v1/users/me/photo')).toHaveLength(0);
    expect(screen.getAllByText('Photo updated')).toHaveLength(1);
    expect(xhr.requests.map(request => request.file?.name)).toEqual(['first.jpg']);

    // Once it's done, a photo dropped goes up as usual.
    await waitFor(() => expect(removeButton.hasAttribute('disabled')).toBe(false));
    dropPhoto(jpeg('dropped.jpg'));
    await waitFor(() => expect(xhr.requests).toHaveLength(2));
    expect(xhr.latest().file?.name).toBe('dropped.jpg');
  });

  it('refuses files that can’t be photos before uploading them', async () => {
    renderPhotoSettings();

    fireEvent.change(await filePicker(), {
      target: {files: [new File(['<svg/>'], 'me.svg', {type: 'image/svg+xml'})]}
    });
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Choose a JPEG, PNG, GIF or WebP image.'
    );
    fireEvent.change(await filePicker(), {target: {files: [jpeg('big.jpg', 21 * 1024 * 1024)]}});
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('Choose a photo of 20 MB or less.')
    );
    expect(xhr.requests).toHaveLength(0);
  });

  it('refuses an image too small once uploaded, and takes the upload back', async () => {
    const {user, api} = renderPhotoSettings();

    await user.upload(await filePicker(), jpeg());
    xhr.latest().respond(201, uploaded(120, 400));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Choose a photo at least 128 pixels wide and tall.'
    );
    await waitFor(() => expect(api.calls('DELETE /api/v1/uploads/:id')).toHaveLength(1));
    expect(api.calls('PUT /api/v1/users/me/photo')).toHaveLength(0);
  });

  it('shows the server’s reason when the photo is refused, and takes the upload back', async () => {
    const {user, api} = renderPhotoSettings({
      routes: {
        'PUT /api/v1/users/me/photo': () =>
          problem(422, 'validation_failed', {
            errors: [{field: 'uploadId', message: 'This image couldn’t be processed.'}]
          })
      }
    });

    await user.upload(await filePicker(), jpeg());
    xhr.latest().respond(201, uploaded(800, 600));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'This image couldn’t be processed.'
    );
    await waitFor(() => expect(api.calls('DELETE /api/v1/uploads/:id')).toHaveLength(1));
    expect(accountButton().querySelector('img')).toBeNull();
  });

  it('keeps the upload when a proxy stopped waiting, and shows the photo made after all', async () => {
    // The server made it the photo, but the proxy in front of it had stopped waiting.
    const {user, api} = renderPhotoSettings({
      routes: {
        'PUT /api/v1/users/me/photo': () => {
          api.setUser({...member, photo: NEXT_PHOTO});
          return new Response('Gateway timeout', {status: 504});
        }
      }
    });
    await filePicker();
    const sessionChecks = api.calls('GET /api/v1/auth/session').length;

    await user.upload(await filePicker(), jpeg());
    xhr.latest().respond(201, uploaded(800, 600));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Your photo may not have changed. Beacon ran into a problem.'
    );
    await waitFor(() =>
      expect(api.calls('GET /api/v1/auth/session').length).toBeGreaterThan(sessionChecks)
    );
    await waitFor(() =>
      expect(accountButton().querySelector('img')?.getAttribute('src')).toBe(NEXT_PHOTO.thumb)
    );
    expect(section().querySelector('img')?.getAttribute('src')).toBe(NEXT_PHOTO.large);
    expect(api.calls('DELETE /api/v1/uploads/:id')).toHaveLength(0);
  });

  it('keeps the upload when Beacon couldn’t be reached, and asks again for your photo', async () => {
    const {user, api} = renderPhotoSettings({
      routes: {
        'PUT /api/v1/users/me/photo': () => {
          throw new TypeError('Failed to fetch');
        }
      }
    });
    await filePicker();
    const sessionChecks = api.calls('GET /api/v1/auth/session').length;

    await user.upload(await filePicker(), jpeg());
    xhr.latest().respond(201, uploaded(800, 600));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Your photo may not have changed. Beacon couldn’t be reached.'
    );
    await waitFor(() =>
      expect(api.calls('GET /api/v1/auth/session').length).toBeGreaterThan(sessionChecks)
    );
    expect(section().querySelector('img')).toBeNull();
    expect(api.calls('DELETE /api/v1/uploads/:id')).toHaveLength(0);
  });

  it('says why the upload itself failed', async () => {
    const {user} = renderPhotoSettings();

    await user.upload(await filePicker(), jpeg());
    xhr.latest().respond(413, {
      type: 'about:blank',
      title: 'upload_too_large',
      status: 413,
      code: 'upload_too_large'
    });

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Choose a photo of 20 MB or less.'
    );
  });

  it('removes your photo after asking, and your initials come back everywhere', async () => {
    const {user, api} = renderPhotoSettings({you: withPhoto(member, 1)});

    await filePicker();
    expect(section().querySelector('img')?.getAttribute('src')).toBe(personPhoto(1).large);
    expect(within(section()).getByRole('button', {name: 'Change photo'})).toBeDefined();
    await user.click(within(section()).getByRole('button', {name: 'Remove photo…'}));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Remove your photo?')).toBeDefined();
    expect(within(dialog).getByText('Your initials show instead.')).toBeDefined();
    await user.click(within(dialog).getByRole('button', {name: 'Remove photo'}));

    expect(await screen.findByText('Photo removed')).toBeDefined();
    expect(api.calls('DELETE /api/v1/users/me/photo')).toHaveLength(1);
    await waitFor(() => expect(accountButton().querySelector('img')).toBeNull());
    expect(within(section()).getByText('TM')).toBeDefined();
    // Remove photo… is gone: focus moves to the way to add one again.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(section()).getByRole('button', {name: 'Upload photo'})
      )
    );
  });

  it('says when your photo couldn’t be removed', async () => {
    const {user} = renderPhotoSettings({
      you: withPhoto(member, 1),
      routes: {'DELETE /api/v1/users/me/photo': () => new Response('Bad gateway', {status: 502})}
    });

    await filePicker();
    await user.click(within(section()).getByRole('button', {name: 'Remove photo…'}));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Remove photo'})
    );

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Your photo wasn’t removed. Beacon ran into a problem.'
    );
    expect(section().querySelector('img')?.getAttribute('src')).toBe(personPhoto(1).large);
  });
});

/** What the page element says about its width. */
const pageWidth = () =>
  document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth;

describe('profile settings’ width', () => {
  it('keeps to a form’s width, the photo and the fields in one column', async () => {
    renderProfileSettings();

    await screen.findByRole('textbox', {name: /^Name/});
    expect(pageWidth()).toBe('form');
  });
});
