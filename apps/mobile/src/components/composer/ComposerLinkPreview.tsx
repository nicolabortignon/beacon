// The composer's link preview: nothing, a loading row while the server is asked, or the card with
// "Remove link preview".

import { LinkPreviewCard, LinkPreviewLoading } from '@/components/media/LinkPreviewCard';
import type { ComposerLinkPreview as State } from '@/lib/linkPreview/useComposerLinkPreview';

export function ComposerLinkPreview({ linkPreview }: { linkPreview: State }) {
  const { card, remove } = linkPreview;
  if (card.kind === 'loading') return <LinkPreviewLoading />;
  if (card.kind === 'preview') return <LinkPreviewCard preview={card.preview} onRemove={remove} />;
  return null;
}
