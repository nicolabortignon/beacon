import {ActionButton, Tooltip, TooltipTrigger} from '@react-spectrum/s2';
import CloseIcon from '@react-spectrum/s2/icons/Close';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {LinkPreviewContent, LinkPreviewSkeleton} from '../../posts/media/LinkPreviewCard';
import type {LinkPreviewDraft} from './useLinkPreviewDraft';

const wrapper = style({paddingX: 12, paddingBottom: 8});

const card = style({position: 'relative', display: 'block'});

const corner = style({position: 'absolute', top: 8, insetEnd: 8});

/**
 * The preview the post will have, as it will look: a skeleton while Beacon fetches it, then the
 * card, with a button that turns it off. Not a link here: the composer stays on the page.
 */
export function DraftLinkPreview({
  draft,
  onRemoved
}: {
  draft: LinkPreviewDraft;
  /** After the preview is turned off, with its button gone: where focus goes. */
  onRemoved: () => void;
}) {
  const {state} = draft;
  if (state.status === 'none') return null;
  return (
    <div className={wrapper}>
      {state.status === 'loading' ? (
        <LinkPreviewSkeleton />
      ) : (
        <div role="group" aria-label="Link preview" className={card}>
          <LinkPreviewContent preview={state.preview} />
          <span className={corner}>
            <TooltipTrigger>
              <ActionButton
                size="S"
                aria-label="Remove link preview"
                onPress={() => {
                  draft.remove();
                  onRemoved();
                }}>
                <CloseIcon />
              </ActionButton>
              <Tooltip>Remove link preview</Tooltip>
            </TooltipTrigger>
          </span>
        </div>
      )}
    </div>
  );
}
