import type {Attachment} from '@beacon/core';
import {ActionButton, LinkButton, Text, Tooltip, TooltipTrigger} from '@react-spectrum/s2';
import ChevronLeftIcon from '@react-spectrum/s2/icons/ChevronLeft';
import ChevronRightIcon from '@react-spectrum/s2/icons/ChevronRight';
import CloseIcon from '@react-spectrum/s2/icons/Close';
import DownloadIcon from '@react-spectrum/s2/icons/Download';
import PauseIcon from '@react-spectrum/s2/icons/Pause';
import PlayIcon from '@react-spectrum/s2/icons/Play';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {type PointerEvent, useEffect, useId, useRef, useState} from 'react';
import {Dialog, Modal, ModalOverlay, useLocale, VisuallyHidden} from 'react-aria-components';
import {downloadHref} from '../../lib/mediaApi';
import {metaFont} from '../../ui/meta' with {type: 'macro'};
import {imageName} from './ImageGrid';
import {imageSrc, variantHeight, variantWidth} from './media';
import {MediaImage} from './MediaImage';

/** How far a finger must travel sideways, in pixels, for a swipe to change the image. */
const SWIPE_DISTANCE = 50;

const overlay = style({
  position: 'fixed',
  inset: 0,
  zIndex: 100,
  backgroundColor: 'transparent-black-900'
});

const modal = style({
  display: 'flex',
  width: 'full',
  height: 'full',
  outlineStyle: 'none'
});

const dialog = style({
  display: 'flex',
  flexDirection: 'column',
  width: 'full',
  height: 'full',
  outlineStyle: 'none'
});

const topBar = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  padding: 12
});

const counter = style({
  ...metaFont(),
  color: 'white'
});

const actions = style({display: 'flex', alignItems: 'center', gap: 8});

const stage = style({
  position: 'relative',
  flexGrow: 1,
  minHeight: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  paddingX: 64,
  paddingBottom: 24,
  touchAction: 'pan-y',
  userSelect: 'none'
});

const picture = style({width: 'full', height: 'full'});

const sideButton = style<{side: 'start' | 'end'}>({
  position: 'absolute',
  top: '50%',
  translateY: '-50%',
  insetStart: {side: {start: 12}},
  insetEnd: {side: {end: 12}}
});

/** Whether the reader has asked for less motion, following changes while open. */
function usePrefersReducedMotion(): boolean {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(
    () => typeof window.matchMedia === 'function' && window.matchMedia(query).matches
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const list = window.matchMedia(query);
    const update = () => setReduced(list.matches);
    list.addEventListener('change', update);
    return () => list.removeEventListener('change', update);
  }, []);
  return reduced;
}

export interface LightboxProps {
  images: Attachment[];
  /** The image showing, or null while the lightbox is closed. */
  index: number | null;
  onIndexChange: (index: number) => void;
  onClose: () => void;
}

/**
 * A post's images, one at a time, filling the screen (the `full` variant), in a modal dialog.
 * Arrow keys, swipes and the buttons at the sides go through them (past the last comes the
 * first); Escape or Close closes it, and focus goes back to the image that opened it. Screen
 * readers hear "Image 2 of 5" as the image changes. Animated GIFs play here, unless the reader
 * prefers reduced motion, with a button to pause or play them.
 */
export function Lightbox({images, index, onIndexChange, onClose}: LightboxProps) {
  const isOpen = index !== null && images.length > 0;
  return (
    <ModalOverlay
      isOpen={isOpen}
      isDismissable
      onOpenChange={open => {
        if (!open) onClose();
      }}
      className={overlay}>
      <Modal className={modal}>
        {isOpen && (
          <LightboxContent
            images={images}
            index={Math.min(index, images.length - 1)}
            onIndexChange={onIndexChange}
            onClose={onClose}
          />
        )}
      </Modal>
    </ModalOverlay>
  );
}

function LightboxContent({
  images,
  index,
  onIndexChange,
  onClose
}: {
  images: Attachment[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
}) {
  const {locale, direction} = useLocale();
  const statusId = useId();
  const reducedMotion = usePrefersReducedMotion();
  const image = images[index]!;
  const count = images.length;
  const [playing, setPlaying] = useState(!reducedMotion);
  const swipe = useRef<{x: number; y: number} | null>(null);
  const dialogRef = useRef<HTMLElement>(null);

  // Each GIF starts as the reader prefers.
  useEffect(() => setPlaying(!reducedMotion), [image.id, reducedMotion]);

  const go = (step: 1 | -1) => onIndexChange((index + step + count) % count);
  // In a right-to-left language, what comes next is on the left.
  const forward = direction === 'rtl' ? -1 : 1;

  // Arrow keys go through the images wherever focus is in the dialog. (React Aria's Dialog takes no
  // key handlers, hence a listener of its own.)
  const onKeyDown = useRef<(event: KeyboardEvent) => void>(() => {});
  onKeyDown.current = event => {
    if (count < 2 || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowRight') go(forward);
    else if (event.key === 'ArrowLeft') go(forward === 1 ? -1 : 1);
    else return;
    event.preventDefault();
  };
  useEffect(() => {
    const element = dialogRef.current;
    if (!element) return;
    const listener = (event: KeyboardEvent) => onKeyDown.current(event);
    element.addEventListener('keydown', listener);
    return () => element.removeEventListener('keydown', listener);
  }, []);

  // One Escape closes the viewer, wherever focus is in it. React Aria's tooltips take an Escape
  // for themselves first, with a listener on the document that stops it going further, so with
  // Close's tooltip showing (on focus, or under the pointer) the viewer took two. This listener
  // on the window hears it before them, and closes the viewer as the modal would: focus goes back
  // to the image that opened it, and the tooltip goes with the viewer.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      const dialog = dialogRef.current;
      if (event.key !== 'Escape' || event.isComposing || !dialog) return;
      if (!(event.target instanceof Node) || !dialog.contains(event.target)) return;
      event.stopPropagation();
      event.preventDefault();
      close.current();
    };
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, []);

  function onPointerDown(event: PointerEvent) {
    swipe.current = event.pointerType === 'mouse' ? null : {x: event.clientX, y: event.clientY};
  }

  function onPointerUp(event: PointerEvent) {
    const start = swipe.current;
    swipe.current = null;
    if (!start || count < 2) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dx) < SWIPE_DISTANCE || Math.abs(dx) <= Math.abs(dy)) return;
    // A swipe to the left brings the next image in from the right.
    go(dx < 0 ? forward : forward === 1 ? -1 : 1);
  }

  const size = image.width && image.height ? {width: image.width, height: image.height} : null;
  const showStill = image.animated && !playing;
  const variant = showStill ? 'large' : 'full';
  const name = imageName(image, index, count);

  return (
    <Dialog
      ref={dialogRef}
      aria-label="Image viewer"
      aria-describedby={statusId}
      className={dialog}
      lang={locale}
      dir={direction}>
      <div className={topBar}>
        <span aria-hidden="true" className={counter}>
          {count > 1 ? `${index + 1} of ${count}` : ''}
        </span>
        <div className={actions}>
          {image.animated && (
            // A button that says what it will do, rather than a toggle: its name changes with it.
            <TooltipTrigger>
              <ActionButton
                isQuiet
                staticColor="white"
                aria-label={playing ? 'Pause animation' : 'Play animation'}
                onPress={() => setPlaying(!playing)}>
                {playing ? <PauseIcon /> : <PlayIcon />}
              </ActionButton>
              <Tooltip>{playing ? 'Pause animation' : 'Play animation'}</Tooltip>
            </TooltipTrigger>
          )}
          <LinkButton
            href={downloadHref(image)}
            download
            variant="secondary"
            fillStyle="outline"
            staticColor="white">
            <DownloadIcon />
            <Text>Download</Text>
          </LinkButton>
          <TooltipTrigger>
            <ActionButton isQuiet staticColor="white" aria-label="Close" onPress={onClose}>
              <CloseIcon />
            </ActionButton>
            <Tooltip>Close</Tooltip>
          </TooltipTrigger>
        </div>
      </div>
      <div className={stage} onPointerDown={onPointerDown} onPointerUp={onPointerUp}>
        <div className={picture}>
          <MediaImage
            key={`${image.id}:${variant}`}
            src={imageSrc(image, variant)}
            alt={name}
            width={size ? variantWidth(size, variant) : undefined}
            height={size ? variantHeight(size, variant) : undefined}
            placeholder={image.placeholder}
            fit="contain"
            loading="eager"
          />
        </div>
        {count > 1 && (
          <>
            <span className={sideButton({side: 'start'})}>
              <ActionButton
                size="L"
                isQuiet
                staticColor="white"
                aria-label="Previous image"
                onPress={() => go(-1)}>
                {direction === 'rtl' ? <ChevronRightIcon /> : <ChevronLeftIcon />}
              </ActionButton>
            </span>
            <span className={sideButton({side: 'end'})}>
              <ActionButton
                size="L"
                isQuiet
                staticColor="white"
                aria-label="Next image"
                onPress={() => go(1)}>
                {direction === 'rtl' ? <ChevronLeftIcon /> : <ChevronRightIcon />}
              </ActionButton>
            </span>
          </>
        )}
      </div>
      <VisuallyHidden>
        <div id={statusId} role="status">
          {`Image ${index + 1} of ${count}`}
        </div>
      </VisuallyHidden>
    </Dialog>
  );
}
