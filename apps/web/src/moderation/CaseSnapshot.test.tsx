import type {ContentSnapshot} from '@beacon/core';
import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {CaseSnapshot} from './CaseSnapshot';

const PHOTO = '01940000-0000-7000-8000-00000000000a';
const FILE = '01940000-0000-7000-8000-00000000000b';

function snapshot(fields: Partial<ContentSnapshot> = {}): ContentSnapshot {
  return {
    id: '01940000-0000-7000-8000-0000000000aa',
    takenAt: '2027-01-02T09:00:00Z',
    body: 'Hello',
    attachments: [],
    pollOptions: null,
    createdAt: '2027-01-02T08:00:00Z',
    editedAt: null,
    ...fields
  };
}

describe('CaseSnapshot', () => {
  it('shows an image placed in the text as a placeholder with its description, loading nothing', () => {
    const body = [
      'Before',
      `![The new office](attachment:${PHOTO})`,
      'After',
      '',
      `![](attachment:${FILE})`
    ].join('\n');
    const {container} = render(
      <CaseSnapshot
        snapshot={snapshot({
          body,
          attachments: [
            {
              kind: 'image',
              name: 'office.jpg',
              contentType: 'image/jpeg',
              size: 1000,
              width: 800,
              height: 600,
              altText: 'The new office'
            }
          ]
        })}
      />
    );

    expect(screen.getByText('Image: The new office')).toBeDefined();
    expect(screen.getByText('Image (no description)')).toBeDefined();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[src], [srcset]')).toBeNull();
    const before = screen.getByText('Before');
    const placeholder = screen.getByText('Image: The new office');
    const after = screen.getByText('After');
    expect(before.compareDocumentPosition(placeholder) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(placeholder.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The attachments are still listed by name below.
    expect(screen.getByText('office.jpg')).toBeDefined();
  });
});
