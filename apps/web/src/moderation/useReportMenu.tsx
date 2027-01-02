import {canReport, type ReportTarget} from '@beacon/core';
import {DialogContainer, MenuItem, Text} from '@react-spectrum/s2';
import ReportAbuseIcon from '@react-spectrum/s2/icons/ReportAbuse';
import {type Key, type ReactElement, type ReactNode, useRef, useState} from 'react';
import {useCurrentUser} from '../lib/session';
import {type ReportContentLabel, ReportDialog} from './ReportDialog';

const REPORT = 'report';

export interface ReportMenu {
  /** "Report…" for the content's menu, unless the reader wrote it (`canReport`). */
  items: ReactElement[];
  /** Handles the menu's action if it's "Report…"; false otherwise. */
  onAction: (key: Key) => boolean;
  /** The report dialog, to render next to the menu. */
  dialog: ReactNode;
}

/**
 * "Report…" for a post's or a comment's overflow menu (see PostCard.tsx and CommentItem.tsx), on
 * what others wrote, and the report dialog it opens.
 */
export function useReportMenu({
  target,
  authorId,
  contentLabel
}: {
  target: ReportTarget;
  authorId: string;
  contentLabel: ReportContentLabel;
}): ReportMenu {
  const readerId = useCurrentUser()?.id;
  const offered = readerId !== undefined && canReport({authorId}, readerId);
  // S2's DialogContainer keeps the last dialog it showed mounted after it closes, so each opening
  // is a fresh dialog (its own key), with nothing chosen or typed.
  const [opening, setOpening] = useState<number | null>(null);
  const openings = useRef(0);
  const close = () => setOpening(null);
  return {
    items: offered
      ? [
          <MenuItem key={REPORT} id={REPORT} textValue="Report">
            <ReportAbuseIcon />
            <Text slot="label">Report…</Text>
          </MenuItem>
        ]
      : [],
    onAction: key => {
      if (key !== REPORT) return false;
      openings.current += 1;
      setOpening(openings.current);
      return true;
    },
    dialog: (
      <DialogContainer onDismiss={close}>
        {opening !== null && (
          <ReportDialog key={opening} target={target} contentLabel={contentLabel} onClose={close} />
        )}
      </DialogContainer>
    )
  };
}
