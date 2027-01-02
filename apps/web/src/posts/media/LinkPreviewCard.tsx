import type {LinkPreview} from '@beacon/core';
import {Skeleton, Text} from '@react-spectrum/s2';
import {focusRing, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useId} from 'react';
import {Link, VisuallyHidden} from 'react-aria-components';
import type {ExternalHref} from '../../lib/links';
import {metaFont} from '../../ui/meta' with {type: 'macro'};
import {MediaImage} from './MediaImage';

/** Wide enough to go above the text, at the card's width, without being blown up. */
function isWide(image: NonNullable<LinkPreview['image']>): boolean {
  return image.height > 0 && image.width / image.height >= 1.5 && image.width >= 400;
}

/** The preview's address, if it's one a card may link to (http or https). */
export function previewHref(url: string): ExternalHref | null {
  return /^https?:\/\/[^\s]+$/i.test(url) ? (url as ExternalHref) : null;
}

/** The site's name, or its host name (without "www.") when it gave none. */
function siteOf(preview: LinkPreview): string {
  if (preview.siteName) return preview.siteName;
  try {
    return new URL(preview.url).hostname.replace(/^www\./, '');
  } catch {
    return preview.url;
  }
}

const shell = style<{layout: 'wide' | 'side' | 'text'}>({
  display: 'flex',
  flexDirection: {layout: {wide: 'column', side: 'row', text: 'row'}},
  overflow: 'hidden',
  borderRadius: 'default',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-200',
  backgroundColor: 'layer-1'
});

const link = style({
  ...focusRing(),
  display: 'block',
  borderRadius: 'default',
  color: 'body',
  textDecoration: 'none'
});

const wideImage = style({display: 'block', width: 'full', maxHeight: 320, overflow: 'hidden'});

const sideImage = style({flexShrink: 0, width: 112, height: 112, alignSelf: 'center'});

const text = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  minWidth: 0,
  flexGrow: 1,
  padding: 12
});

const site = style({
  ...metaFont(),
  color: 'gray-700',
  truncate: true
});

const title = style<{isHovered?: boolean}>({
  font: 'title-sm',
  color: 'title',
  lineClamp: 2,
  overflowWrap: 'anywhere',
  textDecoration: {default: 'none', isHovered: 'underline'}
});

const description = style({
  font: 'body-sm',
  color: 'gray-700',
  lineClamp: 2,
  overflowWrap: 'anywhere'
});

/**
 * What a preview shows: the image (above the text when it's wide, beside it when it isn't), the
 * site's name, the title and two lines of description. All of it is plain text, as fetched.
 */
export function LinkPreviewContent({
  preview,
  ids,
  isHovered = false,
  titleSuffix
}: {
  preview: LinkPreview;
  /** IDs for the site name, title and description, for a link to name itself by. */
  ids?: {site: string; title: string; description: string};
  isHovered?: boolean;
  /** Said after the title by screen readers, e.g. that the link opens a new tab. */
  titleSuffix?: string;
}) {
  const {image} = preview;
  const layout = !image ? 'text' : isWide(image) ? 'wide' : 'side';
  return (
    <span className={shell({layout})} data-layout={layout}>
      {image && (
        <span
          className={layout === 'wide' ? wideImage : sideImage}
          style={layout === 'wide' ? {aspectRatio: `${image.width} / ${image.height}`} : undefined}>
          <MediaImage
            src={image.url}
            alt=""
            width={image.width}
            height={image.height}
            placeholder={image.placeholder}
          />
        </span>
      )}
      <span className={text}>
        <span id={ids?.site} className={site}>
          {siteOf(preview)}
        </span>
        <span id={ids?.title} className={title({isHovered})}>
          {preview.title || preview.url}
          {titleSuffix && <VisuallyHidden elementType="span">{titleSuffix}</VisuallyHidden>}
        </span>
        {preview.description && (
          <span id={ids?.description} className={description}>
            {preview.description}
          </span>
        )}
      </span>
    </span>
  );
}

/**
 * A post's link preview: one link, the whole card, opening the page in a new tab without telling
 * it where the reader came from. Beacon fetched everything in it, image included; the reader's
 * browser never contacts the site until they follow the link.
 */
export function LinkPreviewCard({preview}: {preview: LinkPreview}) {
  const id = useId();
  const ids = {site: `${id}-site`, title: `${id}-title`, description: `${id}-description`};
  const href = previewHref(preview.url);
  if (!href) return null;
  return (
    <Link
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-labelledby={ids.title}
      aria-describedby={preview.description ? `${ids.site} ${ids.description}` : ids.site}
      className={renderProps => link(renderProps)}>
      {({isHovered}) => (
        <LinkPreviewContent
          preview={preview}
          ids={ids}
          isHovered={isHovered}
          titleSuffix=" (opens in a new tab)"
        />
      )}
    </Link>
  );
}

const skeletonCard = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  padding: 12,
  borderRadius: 'default',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-200'
});

/**
 * Where a link preview will be, while Beacon fetches it. Only for the eye: S2's Skeleton makes its
 * placeholder text inert, so screen readers skip it and meet the card when it arrives.
 */
export function LinkPreviewSkeleton() {
  return (
    <div data-link-preview="loading" className={skeletonCard}>
      <Skeleton isLoading>
        <Text>example.com</Text>
        <Text>The title of the page being previewed</Text>
        <Text>A line or two of the page’s description, as the site gives it.</Text>
      </Skeleton>
    </div>
  );
}
