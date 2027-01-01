import type {Attachment} from '@beacon/core';
import ArchiveIcon from '@react-spectrum/s2/icons/Archive';
import CodeIcon from '@react-spectrum/s2/icons/Code';
import DownloadIcon from '@react-spectrum/s2/icons/Download';
import FileIcon from '@react-spectrum/s2/icons/File';
import FileTextIcon from '@react-spectrum/s2/icons/FileText';
import ImageIcon from '@react-spectrum/s2/icons/Image';
import MusicNoteIcon from '@react-spectrum/s2/icons/MusicNote';
import SlideshowIcon from '@react-spectrum/s2/icons/Slideshow';
import TableIcon from '@react-spectrum/s2/icons/Table';
import VideoIcon from '@react-spectrum/s2/icons/Video';
import {focusRing, iconStyle, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {Link} from 'react-aria-components';
import {downloadHref} from '../../lib/mediaApi';
import {type FileIconName, fileIconName, formatFileSize} from './media';

const ICONS: Record<FileIconName, typeof FileIcon> = {
  document: FileTextIcon,
  spreadsheet: TableIcon,
  presentation: SlideshowIcon,
  archive: ArchiveIcon,
  image: ImageIcon,
  video: VideoIcon,
  audio: MusicNoteIcon,
  code: CodeIcon,
  file: FileIcon
};

const list = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  margin: 0,
  padding: 0,
  listStyleType: 'none'
});

const row = style({
  ...focusRing(),
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  paddingX: 12,
  paddingY: 8,
  borderRadius: 'default',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-200',
  backgroundColor: {default: 'transparent', isHovered: 'gray-100'},
  color: 'body',
  textDecoration: 'none'
});

const details = style({
  display: 'flex',
  flexDirection: 'column',
  flexGrow: 1,
  minWidth: 0
});

const fileName = style({font: 'ui', color: 'body', truncate: true});

const fileSize = style({
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: 'gray-700'
});

/** An icon for the kind of file: a document, a spreadsheet, a presentation, an archive… */
export function FileKindIcon({file}: {file: Pick<Attachment, 'contentType' | 'name'>}) {
  const Icon = ICONS[fileIconName(file.contentType, file.name)];
  return <Icon aria-hidden="true" styles={iconStyle({size: 'L', color: 'neutral'})} />;
}

/**
 * A post's files, as rows to download: an icon for the kind of file, its name and its size. Files
 * are only ever downloaded, never shown in the page.
 */
export function FileList({files}: {files: Attachment[]}) {
  if (files.length === 0) return null;
  return (
    <ul aria-label={files.length === 1 ? '1 file' : `${files.length} files`} className={list}>
      {files.map(file => {
        const size = formatFileSize(file.size);
        return (
          <li key={file.id}>
            <Link
              href={downloadHref(file)}
              download
              aria-label={`Download ${file.name}, ${size}`}
              className={renderProps => row(renderProps)}>
              <FileKindIcon file={file} />
              <span className={details}>
                <span className={fileName} title={file.name}>
                  {file.name}
                </span>
                <span className={fileSize}>{size}</span>
              </span>
              <DownloadIcon aria-hidden="true" styles={iconStyle({size: 'M', color: 'neutral'})} />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
