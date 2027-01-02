import {type ContentSnapshot, parseBeaconMarkdown, type ReportedAttachment} from '@beacon/core';
import ImageIcon from '@react-spectrum/s2/icons/Image';
import {iconStyle, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMemo} from 'react';
import {formatDateTime} from '../lib/format';
import {BeaconMarkdown, type RenderImage} from '../posts/BeaconMarkdown';
import {formatFileSize} from '../posts/media/media';
import {metaFont} from '../ui/meta' with {type: 'macro'};

const column = style({display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0});

// Metadata: Geist Mono at a fixed 12px.
const meta = style({...metaFont(), color: 'gray-700', margin: 0});

const quiet = style({font: 'body', color: 'gray-700', margin: 0});

const label = style({font: 'body', fontWeight: 'bold', color: 'neutral', margin: 0});

const list = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  margin: 0,
  paddingStart: 24,
  font: 'body',
  color: 'body',
  overflowWrap: 'anywhere'
});

const item = style({display: 'flex', flexDirection: 'column', gap: 2});

// S2 gap: Spectrum 2 has nothing for an image that isn't there (IllustratedMessage is for empty
// states, and far too big here), so a placed image is an S2 icon and its description, in a box the
// size of a line of text.
const imagePlaceholder = style({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  margin: 0,
  paddingX: 12,
  paddingY: 8,
  borderWidth: 1,
  borderStyle: 'dashed',
  borderColor: 'gray-400',
  borderRadius: 'default',
  font: 'body',
  color: 'gray-800'
});

/**
 * An image the reported post placed in its text. A report keeps no files (and no attachment IDs), so
 * it's never shown: its description stands in, and nothing is loaded.
 */
const renderSnapshotImage: RenderImage = (block, key) => (
  <p key={key} dir="auto" className={imagePlaceholder}>
    <ImageIcon aria-hidden="true" styles={iconStyle({size: 'S', color: 'neutral'})} />
    <span>{block.alt === '' ? 'Image (no description)' : `Image: ${block.alt}`}</span>
  </p>
);

const ATTACHMENT_KIND_LABELS: Readonly<Record<ReportedAttachment['kind'], string>> = {
  image: 'Image',
  file: 'File'
};

/** "Image · 1.2 MB · 1200 × 800 pixels", or for a file its kind and size. */
export function attachmentLine(attachment: ReportedAttachment): string {
  const {kind, size, width, height} = attachment;
  const parts = [ATTACHMENT_KIND_LABELS[kind], formatFileSize(size)];
  if (width && height) parts.push(`${width} × ${height} pixels`);
  return parts.join(' · ');
}

/**
 * What was reported, as it was when reported: its body through the Beacon Markdown renderer (from
 * its syntax tree, never as HTML), with each image its text placed as a placeholder naming it,
 * what its attachments were (never the files, which a report doesn't keep), a poll's options, and
 * when it was written and last edited.
 */
export function CaseSnapshot({snapshot}: {snapshot: ContentSnapshot}) {
  const blocks = useMemo(() => parseBeaconMarkdown(snapshot.body), [snapshot.body]);
  return (
    <div className={column}>
      <p className={meta}>
        <time dateTime={snapshot.createdAt}>{`Written ${formatDateTime(snapshot.createdAt)}`}</time>
        {snapshot.editedAt && (
          <>
            {' · '}
            <time dateTime={snapshot.editedAt}>{`Edited ${formatDateTime(snapshot.editedAt)}`}</time>
          </>
        )}
      </p>
      {snapshot.body.trim() === '' ? (
        <p className={quiet}>No text</p>
      ) : (
        <BeaconMarkdown blocks={blocks} renderImage={renderSnapshotImage} />
      )}
      {snapshot.attachments.length > 0 && (
        <div className={column}>
          <p className={label}>Attachments</p>
          <ul className={list}>
            {snapshot.attachments.map((attachment, index) => (
              <li key={index} className={item}>
                <span dir="auto">{attachment.name}</span>
                <span className={meta}>{attachmentLine(attachment)}</span>
                {attachment.altText && (
                  <span className={meta} dir="auto">{`Description: ${attachment.altText}`}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {snapshot.pollOptions && snapshot.pollOptions.length > 0 && (
        <div className={column}>
          <p className={label}>Poll options</p>
          <ol className={list}>
            {snapshot.pollOptions.map((option, index) => (
              <li key={index} dir="auto">
                {option}
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
