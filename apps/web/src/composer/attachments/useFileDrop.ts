import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {type DragEvent, useRef, useState} from 'react';
import {isDropTakenByText} from '../images/drops';

/** The composer's frame while files are dragged over it. */
export const dropTarget = style({
  outlineStyle: 'dashed',
  outlineWidth: 2,
  outlineOffset: -2,
  outlineColor: 'focus-ring'
});

function carriesFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}

/**
 * Whether the drag is over the drop area's own element. React passes on events from portals
 * opened inside it (the image viewer, a description dialog), which sit elsewhere on the page.
 */
function isOverArea(event: DragEvent): boolean {
  return event.target instanceof Node && event.currentTarget.contains(event.target);
}

/**
 * Files dropped anywhere on the composer. A drop is always taken, so the browser never opens the
 * file in place of the page (and the post being written); while `isDisabled`, or when it lands on
 * a dialog opened from inside (the image viewer, say), it's ignored. Files dropped into the text
 * were taken there already (images go in at the drop point; see ComposerImages).
 */
export function useFileDrop({
  onFiles,
  isDisabled = false
}: {
  onFiles: (files: File[]) => void;
  isDisabled?: boolean;
}) {
  const [isDropTarget, setDropTarget] = useState(false);
  // dragenter and dragleave fire for every element inside, too.
  const depth = useRef(0);
  const dropProps = {
    onDragEnter(event: DragEvent) {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      if (!isOverArea(event)) return;
      depth.current++;
      if (!isDisabled) setDropTarget(true);
    },
    onDragOver(event: DragEvent) {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = isDisabled || !isOverArea(event) ? 'none' : 'copy';
    },
    onDragLeave(event: DragEvent) {
      if (!carriesFiles(event) || !isOverArea(event)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setDropTarget(false);
    },
    onDrop(event: DragEvent) {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      if (!isOverArea(event)) return;
      depth.current = 0;
      setDropTarget(false);
      if (!isDisabled && !isDropTakenByText(event.nativeEvent)) {
        onFiles(Array.from(event.dataTransfer.files));
      }
    }
  };
  return {dropProps, isDropTarget};
}
