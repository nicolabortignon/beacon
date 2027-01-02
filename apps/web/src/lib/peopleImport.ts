import type {
  ImportColumn,
  ImportCounts,
  ImportOutcome,
  ImportPreview,
  ImportResult
} from '@beacon/core';
import {api, contractData} from './api';

/** The largest file the server takes: 1 MiB. */
export const IMPORT_MAX_BYTES = 1024 * 1024;

/** The columns a file may have, as its header row names them. */
export const IMPORT_HEADINGS = [
  'email',
  'name',
  'title',
  'department',
  'location',
  'manager email',
  'role'
] as const;

/** A file with just the header row, to fill in. */
export const IMPORT_TEMPLATE = `${IMPORT_HEADINGS.join(',')}\r\n`;

export const OUTCOME_LABELS: Record<ImportOutcome, string> = {
  create: 'New',
  update: 'Update',
  unchanged: 'Unchanged',
  problem: 'Problem'
};

export const COLUMN_LABELS: Record<ImportColumn, string> = {
  email: 'Email',
  name: 'Name',
  title: 'Title',
  department: 'Department',
  location: 'Location',
  managerEmail: 'Manager',
  role: 'Role'
};

/** Why a chosen file can't be sent: too large, empty, or not UTF-8. */
export class ImportFileError extends Error {}

/**
 * The text of a chosen file, read as strict UTF-8 (so a spreadsheet's other encodings are caught
 * here, with how to fix them, instead of arriving garbled), after checking its size.
 */
export async function readImportFile(file: File): Promise<string> {
  if (file.size > IMPORT_MAX_BYTES) {
    throw new ImportFileError('The file is larger than 1 MiB. Split it into smaller files.');
  }
  if (file.size === 0) throw new ImportFileError('The file is empty.');
  const bytes = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
  } catch {
    throw new ImportFileError(
      'Beacon can’t read this file. Save it as “CSV UTF-8” and choose it again.'
    );
  }
}

export const peopleImportApi = {
  preview: (csv: string): Promise<ImportPreview> =>
    contractData(api.POST('/api/v1/admin/people/import/preview', {body: {csv}})),
  apply: (csv: string): Promise<ImportResult> =>
    contractData(api.POST('/api/v1/admin/people/import', {body: {csv}}))
};

const count = (n: number) => n.toLocaleString('en-GB');

/** What a preview would do: “12 new, 3 to update, 40 unchanged, 2 with problems”. */
export function importSummary(counts: ImportCounts): string {
  const parts = [
    counts.create > 0 && `${count(counts.create)} new`,
    counts.update > 0 && `${count(counts.update)} to update`,
    counts.unchanged > 0 && `${count(counts.unchanged)} unchanged`,
    counts.problem > 0 &&
      (counts.problem === 1 ? '1 with a problem' : `${count(counts.problem)} with problems`)
  ].filter(part => part !== false);
  return parts.join(', ');
}

/** What an import did, and where its links are. */
export function resultSummary(counts: ImportCounts, invitesSent: number): string {
  const people = (n: number) => (n === 1 ? '1 person' : `${count(n)} people`);
  const done =
    counts.create > 0 && counts.update > 0
      ? `${people(counts.create)} invited and ${count(counts.update)} updated.`
      : counts.create > 0
        ? `${people(counts.create)} invited.`
        : counts.update > 0
          ? `${people(counts.update)} updated.`
          : 'Nothing needed changing.';
  if (invitesSent === 0) return done;
  const links = invitesSent === 1 ? '1 invite link is' : `${count(invitesSent)} invite links are`;
  return `${done} ${links} in the results.`;
}

/** How long a download's address lasts: Safari and older Firefox cancel it if it goes at once. */
const DOWNLOAD_URL_MS = 1000;

/**
 * Saves `text` as a CSV file called `name`, with a byte order mark so spreadsheets open it as
 * UTF-8. The file is made in the browser: nothing is fetched.
 */
export function downloadCsv(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([`\ufeff${text}`], {type: 'text/csv;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_MS);
}

/** “beacon-import-results-2027-01-02.csv”, dated today. */
export function resultFileName(today = new Date()): string {
  return `beacon-import-results-${today.toISOString().slice(0, 10)}.csv`;
}
