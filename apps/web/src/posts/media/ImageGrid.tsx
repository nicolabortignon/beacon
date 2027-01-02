import type {Attachment} from '@beacon/core';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {CSSProperties} from 'react';
import {Button} from 'react-aria-components';
import {metaFont} from '../../ui/meta' with {type: 'macro'};
import {
  type GridCell,
  gridLayout,
  imageSizes,
  imageSrc,
  imageSrcSet,
  MEDIA_MAX_WIDTH,
  variantHeight,
  variantWidth
} from './media';
import {MediaImage} from './MediaImage';

/** The tallest a post's only image is shown, in pixels. */
const SINGLE_MAX_HEIGHT = 480;

type Kind = 'pair' | 'triple' | 'quad';

const grid = style<{kind: Kind}>({
  display: 'grid',
  gap: 2,
  width: 'full',
  overflow: 'hidden',
  borderRadius: 'default',
  gridTemplateColumns: {kind: {pair: ['1fr', '1fr'], triple: ['2fr', '1fr'], quad: ['1fr', '1fr']}},
  gridTemplateRows: {kind: {pair: ['1fr'], triple: ['1fr', '1fr'], quad: ['1fr', '1fr']}},
  aspectRatio: {kind: {pair: '2/1', triple: '3/2', quad: '3/2'}}
});

const cellButton = style<{isFocusVisible?: boolean; isFirstOfTriple?: boolean}>({
  position: 'relative',
  display: 'block',
  minWidth: 0,
  minHeight: 0,
  width: 'full',
  height: 'full',
  padding: 0,
  margin: 0,
  borderStyle: 'none',
  backgroundColor: 'gray-100',
  overflow: 'hidden',
  gridRowStart: {isFirstOfTriple: '1'},
  gridRowEnd: {isFirstOfTriple: 'span 2'},
  outlineStyle: {default: 'none', isFocusVisible: 'solid'},
  outlineColor: 'focus-ring',
  outlineWidth: 2,
  outlineOffset: -2
});

const singleButton = style<{isFocusVisible?: boolean}>({
  position: 'relative',
  display: 'block',
  maxWidth: 'full',
  padding: 0,
  margin: 0,
  borderStyle: 'none',
  borderRadius: 'default',
  backgroundColor: 'gray-100',
  overflow: 'hidden',
  outlineStyle: {default: 'none', isFocusVisible: 'solid'},
  outlineColor: 'focus-ring',
  outlineWidth: 2,
  outlineOffset: 2
});

const gifBadge = style({
  position: 'absolute',
  bottom: 8,
  insetStart: 8,
  paddingX: 4,
  borderRadius: 'sm',
  backgroundColor: 'transparent-black-700',
  color: 'white',
  ...metaFont(),
  pointerEvents: 'none'
});

const moreOverlay = style({
  position: 'absolute',
  inset: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  backgroundColor: 'transparent-black-600',
  font: 'heading',
  // After `font`, which sets its own colour.
  color: 'white',
  pointerEvents: 'none'
});

/** What an image is called: its description, or its place among the post's images. */
export function imageName(
  image: Pick<Attachment, 'altText'>,
  index: number,
  count: number
): string {
  const description = image.altText.trim();
  return description === '' ? `Image ${index + 1} of ${count}` : description;
}

function cellName(image: Attachment, cell: GridCell, count: number): string {
  let name = imageName(image, cell.index, count);
  if (image.animated) name += ', GIF';
  if (cell.more > 0) name += `, and ${cell.more} more`;
  return name;
}

export interface ImageGridProps {
  images: readonly Attachment[];
  /** Opens the image at `index` (in the lightbox). */
  onOpen: (index: number) => void;
  /** The pointer or focus has reached an image: a chance to get the lightbox ready. */
  onReach?: () => void;
  /**
   * The widest the images show, in pixels, for the browser to choose their size. Given, it holds
   * however wide the window is (a chat message's frame), so the browser is told that width at
   * most, never the window's. Without it, the feed's (MEDIA_MAX_WIDTH), a share of the window's
   * width below the feed's widest.
   */
  maxWidth?: number;
  /** The tallest an image on its own shows, in pixels: 480 unless somewhere smaller. */
  maxHeight?: number;
}

/**
 * A post's images: one at its own shape (no taller than 480 pixels), two side by side, three as
 * one large and two stacked, four as two by two, and more as two by two with "+N" on the last.
 * Each is a button that opens it in the lightbox. Animated GIFs show as stills, marked "GIF";
 * they play in the lightbox. A chat message shows them smaller (`maxWidth`, `maxHeight`).
 */
export function ImageGrid({
  images,
  onOpen,
  onReach,
  maxWidth,
  maxHeight = SINGLE_MAX_HEIGHT
}: ImageGridProps) {
  const box: GridBox = {
    maxWidth: maxWidth ?? MEDIA_MAX_WIDTH,
    maxHeight,
    isFixed: maxWidth !== undefined
  };
  const {kind, cells} = gridLayout(images.length);
  if (kind === 'none') return null;
  const label = images.length === 1 ? '1 image' : `${images.length} images`;

  if (kind === 'single') {
    const image = images[0]!;
    return (
      <div
        role="group"
        aria-label={label}
        data-layout={kind}
        onPointerEnter={onReach}
        onFocus={onReach}>
        <SingleImage
          image={image}
          name={cellName(image, cells[0]!, 1)}
          onOpen={() => onOpen(0)}
          box={box}
        />
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-label={label}
      data-layout={kind}
      className={grid({kind})}
      onPointerEnter={onReach}
      onFocus={onReach}>
      {cells.map(cell => {
        const image = images[cell.index]!;
        return (
          <Button
            key={image.id}
            aria-label={cellName(image, cell, images.length)}
            className={renderProps =>
              cellButton({...renderProps, isFirstOfTriple: kind === 'triple' && cell.index === 0})
            }
            onPress={() => onOpen(cell.index)}>
            <CellContent image={image} cell={cell} box={box} />
          </Button>
        );
      })}
    </div>
  );
}

/** The most the grid takes: its width, and the height of an image on its own. */
interface GridBox {
  maxWidth: number;
  maxHeight: number;
  /** The width holds at any window width (a chat message's), rather than the feed's. */
  isFixed: boolean;
}

/** A post's: the feed's width, and 480 pixels tall on its own. */
const FEED_BOX: GridBox = {maxWidth: MEDIA_MAX_WIDTH, maxHeight: SINGLE_MAX_HEIGHT, isFixed: false};

/**
 * One image at its own shape, as wide as the column allows and no taller than 480 pixels (or
 * `box`'s height, in a smaller frame), at its `large` variant: a button named `name` that opens it
 * (in the lightbox). A post's or a chat message's only grid image, and each image a post's body
 * places (see PlacedImage).
 */
export function SingleImage({
  image,
  name,
  onOpen,
  box = FEED_BOX
}: {
  image: Attachment;
  name: string;
  onOpen: () => void;
  /** The frame it fits: a post's unless given (ImageGrid's, for a chat message). */
  box?: GridBox;
}) {
  const width = image.width ?? 4;
  const height = image.height ?? 3;
  const frame: CSSProperties = {
    aspectRatio: `${width} / ${height}`,
    width: `min(100%, ${Math.round((box.maxHeight * width) / height)}px)`
  };
  return (
    <Button
      aria-label={name}
      className={renderProps => singleButton(renderProps)}
      style={frame}
      onPress={onOpen}>
      <CellContent image={image} cell={SINGLE_CELL} box={box} />
    </Button>
  );
}

/** The cell of an image on its own (see gridLayout). */
const SINGLE_CELL: GridCell = {index: 0, variant: 'large', more: 0, box: null};

/**
 * How wide `cell`'s image shows, for the browser to choose its variant: on its own, at its shape
 * up to `box.maxHeight` tall; in the grid, filling its cell, so wider than the cell when it's
 * wider than the cell's shape (the sides are cropped). In a fixed frame, that width at most,
 * whatever the window's.
 */
function sizesOf(cell: GridCell, size: {width: number; height: number}, box: GridBox): string {
  const ratio = size.width / size.height;
  const share = cell.box ? Math.max(cell.box.width, cell.box.height * ratio) : 1;
  const width = cell.box ? share * box.maxWidth : Math.min(box.maxWidth, box.maxHeight * ratio);
  return box.isFixed ? `${Math.ceil(width)}px` : imageSizes(width, share);
}

function CellContent({image, cell, box}: {image: Attachment; cell: GridCell; box: GridBox}) {
  const size = image.width && image.height ? {width: image.width, height: image.height} : null;
  return (
    <>
      <MediaImage
        src={imageSrc(image, cell.variant)}
        srcSet={imageSrcSet(image)}
        sizes={size ? sizesOf(cell, size, box) : undefined}
        alt=""
        width={size ? variantWidth(size, cell.variant) : undefined}
        height={size ? variantHeight(size, cell.variant) : undefined}
        placeholder={image.placeholder}
      />
      {image.animated && (
        <span aria-hidden="true" className={gifBadge}>
          GIF
        </span>
      )}
      {cell.more > 0 && (
        <span aria-hidden="true" className={moreOverlay}>
          {`+${cell.more}`}
        </span>
      )}
    </>
  );
}
