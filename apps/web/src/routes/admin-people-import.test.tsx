import type {ImportCounts, ImportPreview, ImportResult, ImportRow} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {closeAllToasts} from '../lib/toast';
import {admin, owner} from '../test/fixtures';
import {json, type MockRoutes, problem} from '../test/mockApi';
import {listed, peopleRoutes} from '../test/peopleAdminFixtures';
import {renderApp} from '../test/renderApp';
import {giveElementsASize, removeElementSizes} from '../test/elementSize';
import {setScreenWidth} from '../test/screenWidth';

const PREVIEW = 'POST /api/v1/admin/people/import/preview';
const IMPORT = 'POST /api/v1/admin/people/import';
const CSV = 'email,name,title\nnia@northwind.example,Nia New,Analyst\n';

function row(line: number, fields: Partial<ImportRow> = {}): ImportRow {
  return {
    line,
    email: `p${line}@northwind.example`,
    name: null,
    outcome: 'unchanged',
    changes: [],
    newLink: false,
    problems: [],
    notes: [],
    ...fields
  };
}

function counted(rows: ImportRow[]): ImportCounts {
  const count = (outcome: ImportRow['outcome']) => rows.filter(r => r.outcome === outcome).length;
  return {
    create: count('create'),
    update: count('update'),
    unchanged: count('unchanged'),
    problem: count('problem')
  };
}

function previewOf(rows: ImportRow[]): ImportPreview {
  return {rows, counts: counted(rows)};
}

const nia = row(2, {
  email: 'nia@northwind.example',
  name: 'Nia New',
  outcome: 'create',
  changes: ['name', 'title'],
  newLink: true
});
const theo = row(3, {
  email: 'theo@northwind.example',
  name: 'Theo Mensah',
  outcome: 'update',
  changes: ['title', 'managerEmail'],
  notes: ['Name left as it is: people who have joined choose their own.']
});
const cleanPreview = previewOf([nia, theo, row(4)]);

const result: ImportResult = {
  ...cleanPreview,
  invitesSent: 1,
  resultCsv:
    'email,name,result,invite link,link expires\r\nnia@northwind.example,Nia New,Invited,https://beacon.example/invite/abc,2027-01-09\r\n'
};

function renderImport({
  user = owner,
  routes = {}
}: {user?: typeof owner; routes?: MockRoutes} = {}) {
  const people = peopleRoutes([listed(owner), listed(admin)], user);
  return renderApp('/admin/people/import', {user, routes: {...people.routes, ...routes}});
}

function isDisabled(button: HTMLElement): boolean {
  return button.hasAttribute('disabled') || button.getAttribute('aria-disabled') === 'true';
}

/** The page's file picker, once the page is there. */
async function filePicker(): Promise<HTMLInputElement> {
  await screen.findByRole('button', {name: 'Choose file'});
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error('no file picker');
  return input;
}

function csvFile(content: BlobPart = CSV, name = 'people.csv'): File {
  return new File([content], name, {type: 'text/csv'});
}

/** Catches files the page saves, as their names and text (without the byte order mark). */
function catchDownloads() {
  const saved: {name: string; blob: Blob}[] = [];
  let next: Blob | undefined;
  URL.createObjectURL = vi.fn((blob: Blob) => {
    next = blob;
    return 'blob:file';
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    if (next) saved.push({name: this.download, blob: next});
  });
  return {
    saved,
    text: async (index: number) =>
      new TextDecoder().decode(
        new Uint8Array((await saved[index]?.blob.arrayBuffer()) ?? new ArrayBuffer(0)).slice(3)
      )
  };
}

describe('admin: importing people', () => {
  beforeEach(() => closeAllToasts());
  afterEach(() => vi.restoreAllMocks());

  it('is reached from People, whose tab stays chosen', async () => {
    const people = peopleRoutes([listed(owner), listed(admin)], owner);
    const {user, router} = renderApp('/admin/people', {routes: people.routes});
    await user.click(await screen.findByRole('link', {name: 'Import people'}));

    expect(await screen.findByRole('heading', {level: 1, name: 'Import people'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/admin/people/import');
    expect(screen.getByRole('tab', {name: 'People'}).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('link', {name: 'Back to People'}).getAttribute('href')).toBe(
      '/admin/people'
    );
  });

  it('says what the file needs, and offers a template', async () => {
    const downloads = catchDownloads();
    const {user} = renderImport({user: admin});
    await screen.findByRole('heading', {name: 'What the file needs'});
    expect(screen.getByText(/only owners can import admins/)).toBeDefined();

    await user.click(screen.getByRole('button', {name: 'Download template'}));

    expect(downloads.saved[0]?.name).toBe('beacon-people-template.csv');
    expect(await downloads.text(0)).toBe(
      'email,name,title,department,location,manager email,role\r\n'
    );
  });

  it('previews a chosen file, row by row', async () => {
    const {user, api} = renderImport({routes: {[PREVIEW]: () => json(cleanPreview)}});

    await user.upload(await filePicker(), csvFile());

    const heading = await screen.findByRole('heading', {name: 'Preview of people.csv'});
    // The button that chose the file is gone: focus goes to what replaced it.
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(api.calls(PREVIEW)[0]?.body).toEqual({csv: CSV});
    expect(screen.getByText('1 new, 1 to update, 1 unchanged')).toBeDefined();
    const table = screen.getByRole('grid', {name: 'Rows of people.csv'});
    const theoRow = within(table).getByRole('row', {name: /theo@northwind\.example/});
    expect(theoRow.textContent).toContain('Update');
    expect(theoRow.textContent).toContain('Changes title, manager');
    expect(theoRow.textContent).toContain('Name left as it is');
    const niaRow = within(table).getByRole('row', {name: /nia@northwind\.example/});
    expect(niaRow.textContent).toContain('Gets an invite link');
    expect(isDisabled(screen.getByRole('button', {name: 'Import 2 people'}))).toBe(false);
  });

  it('shows the rows with problems first, and imports nothing until they’re fixed', async () => {
    const broken = row(5, {
      email: 'boss@northwind.example',
      outcome: 'problem',
      changes: ['role'],
      newLink: true,
      problems: [{column: 'role', message: 'Only owners can import admins.'}]
    });
    const {user} = renderImport({
      user: admin,
      routes: {[PREVIEW]: () => json(previewOf([nia, broken]))}
    });

    await user.upload(await filePicker(), csvFile());

    expect(await screen.findByText('Fix 1 row before importing')).toBeDefined();
    await user.click(screen.getByRole('button', {name: 'Choose another file'}));
    const chooseHeading = await screen.findByRole('heading', {name: 'Choose a file'});
    await waitFor(() => expect(document.activeElement).toBe(chooseHeading));
    await user.upload(await filePicker(), csvFile());
    await screen.findByText('Fix 1 row before importing');
    const table = screen.getByRole('grid', {name: 'Rows of people.csv'});
    expect(within(table).queryByRole('row', {name: /nia@/})).toBeNull();
    const bossRow = within(table).getByRole('row', {name: /boss@/});
    expect(bossRow.textContent).toContain('Role: Only owners can import admins.');
    expect(bossRow.textContent).not.toContain('invite link');
    expect(isDisabled(screen.getByRole('button', {name: 'Import 1 person'}))).toBe(true);

    // Every row, on asking.
    await user.click(screen.getByRole('button', {name: /Show/}));
    await user.click(await screen.findByRole('option', {name: 'All rows (2)'}));
    // The table starts again with the new choice.
    const everyRow = await screen.findByRole('grid', {name: 'Rows of people.csv'});
    expect(await within(everyRow).findByRole('row', {name: /nia@/})).toBeDefined();
  });

  it('says why a file can’t be read as a whole', async () => {
    const {user} = renderImport({
      routes: {
        [PREVIEW]: () =>
          problem(422, 'validation_failed', {
            errors: [
              {field: 'csv', message: 'Beacon can’t import the column “Phone”.'},
              {field: 'csv', message: 'The file needs an “email” column, named in its first row.'}
            ]
          })
      }
    });

    await user.upload(await filePicker(), csvFile('phone\n1\n'));

    const alert = await screen.findByText('This file can’t be imported');
    const box = alert.closest('[role="alert"], section') ?? document.body;
    expect(box.textContent).toContain('Beacon can’t import the column “Phone”.');
    expect(box.textContent).toContain('needs an “email” column');
  });

  it('catches files that aren’t UTF-8 before sending them', async () => {
    const {user, api} = renderImport();

    await user.upload(await filePicker(), csvFile(new Uint8Array([0xc9, 0x6c, 0x6f])));

    expect(
      await screen.findByText(
        'Beacon can’t read this file. Save it as “CSV UTF-8” and choose it again.'
      )
    ).toBeDefined();
    expect(api.calls(PREVIEW)).toHaveLength(0);
  });

  it('imports once asked, then offers the results with their links', async () => {
    const downloads = catchDownloads();
    const {user, api, queryClient} = renderImport({
      routes: {[PREVIEW]: () => json(cleanPreview), [IMPORT]: () => json(result)}
    });
    await user.upload(await filePicker(), csvFile());
    await user.click(await screen.findByRole('button', {name: 'Import 2 people'}));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('heading', {name: 'Import 2 people?'})).toBeDefined();
    expect(dialog.textContent).toContain('1 person will be invited');
    await user.click(within(dialog).getByRole('button', {name: 'Import'}));

    expect(await screen.findByText('Import complete')).toBeDefined();
    expect(api.calls(IMPORT)[0]?.body).toEqual({csv: CSV});
    expect(
      screen.getByText(/1 person invited and 1 updated\. 1 invite link is in the results\./)
    ).toBeDefined();
    expect(screen.getByText(/the links can’t be shown again/)).toBeDefined();

    await user.click(screen.getByRole('button', {name: 'Download results'}));

    expect(downloads.saved[0]?.name).toMatch(/^beacon-import-results-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(await downloads.text(0)).toBe(result.resultCsv);
    expect(screen.getByText(/Share each link with its person/)).toBeDefined();

    // Moving on, the links go from memory.
    const holdsLinks = () =>
      queryClient
        .getMutationCache()
        .getAll()
        .some(mutation => JSON.stringify(mutation.state.data ?? null).includes('invite/abc'));
    expect(holdsLinks()).toBe(true);
    await user.click(screen.getByRole('button', {name: 'Import another file'}));
    await screen.findByRole('heading', {name: 'Choose a file'});
    await waitFor(() => expect(holdsLinks()).toBe(false));
  });

  it('checks again when people changed since the preview', async () => {
    const {user, api} = renderImport({
      routes: {
        [PREVIEW]: () => json(cleanPreview),
        [IMPORT]: () => problem(409, 'email_taken')
      }
    });
    await user.upload(await filePicker(), csvFile());
    await user.click(await screen.findByRole('button', {name: 'Import 2 people'}));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Import'})
    );

    expect(
      await screen.findByText(
        'Nothing was imported: people changed since the preview. It’s updated.'
      )
    ).toBeDefined();
    await waitFor(() => expect(api.calls(PREVIEW)).toHaveLength(2));
    expect(screen.queryByRole('button', {name: 'Try again'})).toBeNull();
  });

  it('offers to import again when Beacon couldn’t be reached', async () => {
    let reachable = false;
    const {user, api} = renderImport({
      routes: {
        [PREVIEW]: () => json(cleanPreview),
        [IMPORT]: () => {
          if (!reachable) throw new TypeError('Failed to fetch');
          return json(result);
        }
      }
    });
    await user.upload(await filePicker(), csvFile());
    await user.click(await screen.findByRole('button', {name: 'Import 2 people'}));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Import'})
    );
    expect(
      await screen.findByText(
        'Nothing was imported. Beacon couldn’t be reached. Check your connection and try again.'
      )
    ).toBeDefined();

    reachable = true;
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(await screen.findByText('Import complete')).toBeDefined();
    expect(api.calls(IMPORT)).toHaveLength(2);
  });

  it('shows long files a hundred rows at a time', async () => {
    const rows = Array.from({length: 250}, (_, index) => row(index + 2));
    const {user} = renderImport({routes: {[PREVIEW]: () => json(previewOf(rows))}});
    await user.upload(await filePicker(), csvFile());

    const table = await screen.findByRole('grid', {name: 'Rows of people.csv'});
    // The header row, then the first hundred.
    expect(within(table).getAllByRole('row')).toHaveLength(101);
    await user.click(screen.getByRole('button', {name: 'Show more rows (150 more)'}));
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(201));
  });
});

/** What the page element says about its width. */
const pageWidth = () =>
  document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth;

describe('admin: importing people, across the page', () => {
  beforeEach(() => closeAllToasts());
  afterEach(removeElementSizes);

  it('spans the page, the preview’s details taking the most of it', async () => {
    setScreenWidth(1440);
    // S2's table shares its width among its columns, and jsdom has none to share. It draws only
    // the columns inside the window, which jsdom makes 1024px wide.
    giveElementsASize({width: 1120});
    vi.stubGlobal('innerWidth', 1440);
    const {user} = renderImport({routes: {[PREVIEW]: () => json(cleanPreview)}});

    await user.upload(await filePicker(), csvFile());

    const table = await screen.findByRole('grid', {name: 'Rows of people.csv'});
    expect(pageWidth()).toBe('full');
    const widths = Object.fromEntries(
      within(table)
        .getAllByRole('columnheader')
        .map(header => [header.textContent, parseFloat(header.style.width)])
    );
    expect(widths.Line).toBe(64);
    expect(widths.Result).toBe(128);
    expect(widths.Name).toBeLessThanOrEqual(320);
    expect(widths.Details).toBeGreaterThan(widths.Email!);
    expect(Object.values(widths).reduce((sum, width) => sum + width, 0)).toBe(1120);
  });
});
