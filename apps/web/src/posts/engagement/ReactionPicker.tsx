import {REACTION_EMOJI, REACTION_TYPES, type ReactionType} from '@beacon/core';
import {ActionButton, Tooltip, TooltipTrigger} from '@react-spectrum/s2';
import EmojiIcon from '@react-spectrum/s2/icons/Emoji';
import {focusRing, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {type KeyboardEvent, type PointerEvent, useEffect, useRef, useState} from 'react';
import {Popover, ToggleButton, Toolbar} from 'react-aria-components';
import {REACTION_LABELS} from './reactions';

// The reaction picker, one of the design's gap components: Beacon's seven reactions as a React
// Aria toolbar. The emoji are drawn with the platform's own emoji font; nothing is downloaded.

/** How long the pointer rests on "Choose reaction" before the picker opens by itself. */
export const HOVER_OPEN_MS = 500;
/** How long a picker opened by hover stays after the pointer leaves it, to reach it. */
const HOVER_CLOSE_MS = 300;

const toolbar = style({display: 'flex', gap: 2, padding: 4});

const reactionButton = style({
  ...focusRing(),
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  size: 40,
  padding: 0,
  borderRadius: 'full',
  borderWidth: 2,
  borderStyle: 'solid',
  borderColor: {
    default: 'transparent',
    isSelected: {default: 'transparent', forcedColors: 'Highlight'}
  },
  backgroundColor: {
    default: 'transparent',
    isHovered: 'gray-100',
    isSelected: 'gray-200',
    isPressed: 'gray-300'
  },
  fontSize: '[24px]',
  lineHeight: '[1]',
  cursor: 'default',
  transition: 'default'
});

const popover = style({
  borderRadius: 'full',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-200',
  backgroundColor: 'layer-2',
  boxShadow: 'elevated',
  outlineStyle: 'none'
});

const anchor = style({display: 'inline-flex'});

export interface ReactionPickerProps {
  /** The reader's current reaction, shown pressed. */
  value: ReactionType | null;
  /** Called with the chosen reaction; choosing the current one again removes it (null). */
  onChange: (type: ReactionType | null) => void;
  /** Focus the current reaction (or Like) when the picker appears. */
  autoFocus?: boolean;
}

/**
 * The seven reactions as a toolbar: the arrow keys, Home and End move between them, and Enter or
 * Space chooses one. Each is named by its label ("Like"), which hovering or focusing it shows.
 */
export function ReactionPicker({value, onChange, autoFocus = false}: ReactionPickerProps) {
  const focused = value ?? 'like';
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Home' && event.key !== 'End') return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
    const target = event.key === 'Home' ? buttons[0] : buttons.at(-1);
    if (!target) return;
    event.preventDefault();
    target.focus();
  }
  return (
    <div onKeyDown={onKeyDown}>
      <Toolbar aria-label="Reactions" className={toolbar}>
        {REACTION_TYPES.map(type => (
          <TooltipTrigger key={type} placement="top" delay={300}>
            <ToggleButton
              aria-label={REACTION_LABELS[type]}
              isSelected={value === type}
              autoFocus={autoFocus && type === focused}
              onChange={() => onChange(value === type ? null : type)}
              className={renderProps => reactionButton(renderProps)}>
              {REACTION_EMOJI[type]}
            </ToggleButton>
            <Tooltip>{REACTION_LABELS[type]}</Tooltip>
          </TooltipTrigger>
        ))}
      </Toolbar>
    </div>
  );
}

export interface ChooseReactionButtonProps {
  value: ReactionType | null;
  onChange: (type: ReactionType | null) => void;
}

/**
 * "Choose reaction": opens the picker when pressed, with focus on the current reaction, as a
 * dialog that Escape closes. Resting the pointer on it for half a second opens the picker too,
 * without taking focus; it stays while the pointer is on the button or the picker, and Escape
 * closes it wherever focus is.
 */
export function ChooseReactionButton({value, onChange}: ChooseReactionButtonProps) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const [openedBy, setOpenedBy] = useState<'press' | 'hover' | null>(null);
  const openTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(
    () => () => {
      clearTimeout(openTimer.current);
      clearTimeout(closeTimer.current);
    },
    []
  );

  // Content that hover opened must close with Escape without moving focus or the pointer. The
  // Escape is caught on its way down and goes no further, so it doesn't also cancel whatever has
  // focus, such as a comment being edited.
  useEffect(() => {
    if (openedBy !== 'hover') return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpenedBy(null);
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [openedBy]);

  function pointerEnter(event: PointerEvent) {
    if (event.pointerType === 'touch') return;
    clearTimeout(closeTimer.current);
    if (openedBy !== null) return;
    clearTimeout(openTimer.current);
    openTimer.current = setTimeout(
      () => setOpenedBy(current => current ?? 'hover'),
      HOVER_OPEN_MS
    );
  }

  function pointerLeave() {
    clearTimeout(openTimer.current);
    if (openedBy !== 'hover') return;
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(
      () => setOpenedBy(current => (current === 'hover' ? null : current)),
      HOVER_CLOSE_MS
    );
  }

  function choose(type: ReactionType | null) {
    setOpenedBy(null);
    onChange(type);
  }

  return (
    <>
      <span
        ref={anchorRef}
        className={anchor}
        onPointerEnter={pointerEnter}
        onPointerLeave={pointerLeave}>
        <ActionButton
          isQuiet
          aria-label="Choose reaction"
          aria-haspopup="dialog"
          aria-expanded={openedBy !== null}
          onPress={() => {
            clearTimeout(openTimer.current);
            setOpenedBy(current => (current === 'press' ? null : 'press'));
          }}>
          <EmojiIcon />
        </ActionButton>
      </span>
      {openedBy !== null && (
        // Pressed, it's a dialog that takes focus; opened by hover, it leaves focus alone.
        <Popover
          key={openedBy}
          triggerRef={anchorRef}
          isOpen
          isNonModal={openedBy === 'hover'}
          onOpenChange={isOpen => {
            if (!isOpen) setOpenedBy(null);
          }}
          placement="top start"
          aria-label="Choose a reaction"
          className={popover}>
          <div
            onPointerEnter={() => clearTimeout(closeTimer.current)}
            onPointerLeave={pointerLeave}>
            <ReactionPicker value={value} onChange={choose} autoFocus={openedBy === 'press'} />
          </div>
        </Popover>
      )}
    </>
  );
}
