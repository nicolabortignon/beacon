import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  IMPORT_MAX_BYTES,
  IMPORT_TEMPLATE,
  ImportFileError,
  downloadCsv,
  importSummary,
  readImportFile,
  resultSummary
} from './peopleImport';

function csvFile(content: BlobPart, name = 'people.csv'): File {
  return new File([content], name, {type: 'text/csv'});
}

describe('readImportFile', () => {
  it('reads UTF-8 text, accents and all', async () => {
    await expect(readImportFile(csvFile('email,name\nelodie@x.org,Élodie\n'))).resolves.toBe(
      'email,name\nelodie@x.org,Élodie\n'
    );
  });

  it('keeps a byte order mark for the server to skip', async () => {
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, 0x65]);
    await expect(readImportFile(csvFile(bom))).resolves.toBe('\ufeffe');
  });

  it('refuses files that aren’t UTF-8, saying how to save one that is', async () => {
    // "Élodie" in Windows-1252, as Excel's plain CSV saves it.
    const latin1 = new Uint8Array([0xc9, 0x6c, 0x6f, 0x64, 0x69, 0x65]);
    const reading = readImportFile(csvFile(latin1));
    await expect(reading).rejects.toBeInstanceOf(ImportFileError);
    await expect(reading).rejects.toThrow(
      'Beacon can’t read this file. Save it as “CSV UTF-8” and choose it again.'
    );
  });

  it('refuses files over 1 MiB before reading them', async () => {
    const big = csvFile(new Uint8Array(IMPORT_MAX_BYTES + 1));
    await expect(readImportFile(big)).rejects.toThrow(
      'The file is larger than 1 MiB. Split it into smaller files.'
    );
  });

  it('refuses empty files', async () => {
    await expect(readImportFile(csvFile(''))).rejects.toThrow('The file is empty.');
  });
});

describe('summaries', () => {
  it('says what a preview would do, leaving out what doesn’t happen', () => {
    expect(importSummary({create: 12, update: 3, unchanged: 40, problem: 2})).toBe(
      '12 new, 3 to update, 40 unchanged, 2 with problems'
    );
    expect(importSummary({create: 1, update: 0, unchanged: 0, problem: 1})).toBe(
      '1 new, 1 with a problem'
    );
    expect(importSummary({create: 0, update: 0, unchanged: 3000, problem: 0})).toBe(
      '3,000 unchanged'
    );
  });

  it('says what an import did', () => {
    expect(resultSummary({create: 12, update: 3, unchanged: 40, problem: 0}, 13)).toBe(
      '12 people invited and 3 updated. 13 invite links are in the results.'
    );
    expect(resultSummary({create: 1, update: 0, unchanged: 2, problem: 0}, 1)).toBe(
      '1 person invited. 1 invite link is in the results.'
    );
    expect(resultSummary({create: 0, update: 0, unchanged: 2, problem: 0}, 0)).toBe(
      'Nothing needed changing.'
    );
    expect(resultSummary({create: 0, update: 2, unchanged: 0, problem: 0}, 0)).toBe(
      '2 people updated.'
    );
  });
});

describe('downloadCsv', () => {
  afterEach(() => vi.restoreAllMocks());

  it('saves the text as a UTF-8 CSV file that spreadsheets open in UTF-8', async () => {
    const blobs: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return 'blob:results';
    });
    URL.revokeObjectURL = vi.fn();
    const clicked: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      clicked.push(this);
    });

    vi.useFakeTimers();
    downloadCsv('results.csv', 'email\r\nada@x.org\r\n');
    // Some browsers cancel a download whose address goes at once.
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    vi.runAllTimers();
    vi.useRealTimers();

    expect(clicked).toHaveLength(1);
    expect(clicked[0]?.download).toBe('results.csv');
    expect(clicked[0]?.href).toBe('blob:results');
    expect(blobs[0]?.type).toBe('text/csv;charset=utf-8');
    const bytes = new Uint8Array((await blobs[0]?.arrayBuffer()) ?? new ArrayBuffer(0));
    // A byte order mark first (Blob.text() would hide it), then the text.
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(bytes.slice(3))).toBe('email\r\nada@x.org\r\n');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:results');
  });

  it('offers a template of just the header row', () => {
    expect(IMPORT_TEMPLATE).toBe('email,name,title,department,location,manager email,role\r\n');
  });
});
