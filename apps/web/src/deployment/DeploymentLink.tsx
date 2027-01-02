import {css, focusRing, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {Link} from 'react-aria-components';
import {hitArea} from '../ui/hitArea' with {type: 'macro'};
import {metaFont} from '../ui/meta' with {type: 'macro'};

// Metadata, as a link, the same as the footer's version link (changelog/VersionLink.tsx): Geist
// Mono at a fixed 12px in the metadata grey, underlined on hover and keyboard focus.
const link = style({
  ...focusRing(),
  ...metaFont(),
  // The box the hit area is centred on.
  position: 'relative',
  borderRadius: 'sm',
  color: {default: 'gray-700', isHovered: 'gray-900', forcedColors: 'LinkText'},
  textDecoration: {default: 'none', isHovered: 'underline', isFocusVisible: 'underline'},
  disableTapHighlight: true
});

// What you can press is at least 24px square, 44px on touch screens (ui/hitArea.ts).
const target = css(hitArea(24, 44));

/** "Current deployment", the footer's link to Admin › Deployment (Nunki), for owners and admins. */
export function DeploymentLink() {
  return (
    <Link href="/admin/deployment" className={renderProps => `${link(renderProps)} ${target}`}>
      Current deployment
    </Link>
  );
}
