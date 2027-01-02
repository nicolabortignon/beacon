import {fireEvent, render, screen} from '@testing-library/react';
import type {ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {describe, expect, it, vi} from 'vitest';
import {localFile} from '../../test/mediaFixtures';
import {useFileDrop} from './useFileDrop';

function Target({
  onFiles,
  isDisabled,
  children
}: {
  onFiles: (files: File[]) => void;
  isDisabled?: boolean;
  children?: ReactNode;
}) {
  const {dropProps, isDropTarget} = useFileDrop({onFiles, isDisabled});
  return (
    <div data-testid="target" data-drop-target={isDropTarget || undefined} {...dropProps}>
      {children}
    </div>
  );
}

const target = () => screen.getByTestId('target');

describe('useFileDrop', () => {
  it('marks the target while files are over it, and takes them when they’re dropped', () => {
    const onFiles = vi.fn();
    render(<Target onFiles={onFiles} />);
    const photo = localFile('a.png', 'image/png');
    const dataTransfer = {types: ['Files'], files: [photo], dropEffect: 'none'};

    fireEvent.dragEnter(target(), {dataTransfer});
    expect(target().dataset.dropTarget).toBe('true');
    // Entering something inside, then leaving it, keeps the mark.
    fireEvent.dragEnter(target(), {dataTransfer});
    fireEvent.dragLeave(target(), {dataTransfer});
    expect(target().dataset.dropTarget).toBe('true');
    expect(fireEvent.dragOver(target(), {dataTransfer})).toBe(false);
    expect(dataTransfer.dropEffect).toBe('copy');

    expect(fireEvent.drop(target(), {dataTransfer})).toBe(false);

    expect(onFiles).toHaveBeenCalledWith([photo]);
    expect(target().dataset.dropTarget).toBeUndefined();
  });

  it('leaves drags of text alone, for the editor', () => {
    const onFiles = vi.fn();
    render(<Target onFiles={onFiles} />);
    const dataTransfer = {types: ['text/plain'], files: []};

    expect(fireEvent.dragOver(target(), {dataTransfer})).toBe(true);
    expect(fireEvent.drop(target(), {dataTransfer})).toBe(true);

    expect(onFiles).not.toHaveBeenCalled();
  });

  it('takes files but ignores them while attachments are off, so the page stays', () => {
    const onFiles = vi.fn();
    render(<Target onFiles={onFiles} isDisabled />);
    const photo = localFile('a.png', 'image/png');
    const dataTransfer = {types: ['Files'], files: [photo], dropEffect: ''};

    fireEvent.dragEnter(target(), {dataTransfer});
    expect(target().dataset.dropTarget).toBeUndefined();
    fireEvent.dragOver(target(), {dataTransfer});
    expect(dataTransfer.dropEffect).toBe('none');
    // Taken, so the browser doesn't open the file in place of the page.
    expect(fireEvent.drop(target(), {dataTransfer})).toBe(false);

    expect(onFiles).not.toHaveBeenCalled();
  });

  it('ignores files dropped on a dialog it opened, which sits elsewhere on the page', () => {
    const onFiles = vi.fn();
    // A viewer or dialog opened from inside: in the target's React tree, not in its element.
    render(
      <Target onFiles={onFiles}>
        {createPortal(<div data-testid="dialog" />, document.body)}
      </Target>
    );
    const dialog = screen.getByTestId('dialog');
    const photo = localFile('a.png', 'image/png');
    const dataTransfer = {types: ['Files'], files: [photo], dropEffect: ''};

    fireEvent.dragEnter(dialog, {dataTransfer});
    expect(target().dataset.dropTarget).toBeUndefined();
    fireEvent.dragOver(dialog, {dataTransfer});
    expect(dataTransfer.dropEffect).toBe('none');
    // Still taken, so the browser doesn't open the file in place of the page.
    expect(fireEvent.drop(dialog, {dataTransfer})).toBe(false);
    expect(onFiles).not.toHaveBeenCalled();

    // The target itself still takes them.
    fireEvent.drop(target(), {dataTransfer});
    expect(onFiles).toHaveBeenCalledWith([photo]);
  });
});
