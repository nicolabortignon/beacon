import {orgBrand} from '@beacon/core';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useQuery} from '@tanstack/react-query';
import {useState} from 'react';
import {setupStatusQuery} from '../lib/session';

/*
 * The organisation's brand (Fomalhaut part 3): its logo beside its name, or Beacon's wordmark
 * while it has no logo. The header shows it at 32px (`M`); the sign-in, setup and invite screens
 * at 64px (`L`). It reads `GET /setup` through `setupStatusQuery`, which the admin page updates
 * when the name or logo changes.
 *
 * The S2 gap: S2 1.9.0 has no brand or logo component. Its `Image` was considered and doesn't fit:
 * it takes no `srcSet` beside a plain `src` (a TODO in its source), and its list-of-sources form
 * renders a `<picture>` whose `<img>` has neither, which the HTML spec counts as `complete` before
 * anything has loaded, so `Image` (which checks `complete` and `naturalWidth` when it mounts) can
 * take a loading logo for a broken one. It also paints `gray-100` behind the image, which would
 * frame a transparent logo in a grey square, and on failure it can only draw a fallback inside its
 * box, not remove the box.
 *
 * It composes a plain `<img>`, decorative (`alt=""`, since the name beside it says whose logo it
 * is), and the name as text.
 *
 * Tokens: the name and the wordmark are `title-lg` in `heading`, as Beacon's wordmark always was.
 * The mark is a 32 or 64 box on S2's sizing scale (so 40 or 80 at the touch scale), 8 or 16 from
 * the name. No colour of its own: logos are transparent.
 *
 * Behaviour: not interactive; screen readers read the name. In the header a long name is cut short
 * with an ellipsis (its full text stays in the DOM and in `title`); on the sign-in screens it wraps.
 * The mark's box is reserved, so nothing moves when the logo loads. `srcSet` gives 1× screens the
 * `small` square (96px) and sharper ones `large` (192px): at the touch scale the header's mark is
 * 40px, more than `small` covers at 3×. A logo that fails to load is dropped and the name stays; a
 * new logo (a new ID, so a new address) is tried afresh.
 *
 * Its exit: an S2 `Image` that takes `srcSet` with `src` and can be left out on failure, or an S2
 * brand component.
 */

export type OrgBrandSize = 'M' | 'L';

const lockup = style<{size: OrgBrandSize}>({
  display: 'flex',
  alignItems: 'center',
  gap: {size: {M: 8, L: 16}},
  // Lets a long name shrink inside whatever holds it, instead of widening it.
  minWidth: 0
});

const mark = style<{size: OrgBrandSize}>({
  display: 'block',
  flexShrink: 0,
  size: {size: {M: 32, L: 64}},
  // Wide logos come padded into the square already; `contain` keeps anything else whole.
  objectFit: 'contain'
});

const wordmark = style({font: 'title-lg', color: 'heading'});

const orgName = style<{size: OrgBrandSize}>({
  font: 'title-lg',
  color: 'heading',
  minWidth: 0,
  // In the header a long name gives way to search and the account menu; elsewhere it wraps.
  overflow: {size: {M: 'hidden'}},
  whiteSpace: {size: {M: 'nowrap'}},
  textOverflow: {size: {M: 'ellipsis'}},
  overflowWrap: 'anywhere'
});

const MARK_PX: Record<OrgBrandSize, number> = {M: 32, L: 64};

/** The organisation's logo and name, or Beacon's wordmark without a logo (see the notes above). */
export function OrgBrand({size = 'M'}: {size?: OrgBrandSize}) {
  const {name, logo} = orgBrand(useQuery(setupStatusQuery).data);
  // The logo that failed to load, by ID: a new one gets its own try.
  const [failedId, setFailedId] = useState<string | null>(null);
  if (!logo) return <span className={wordmark}>Beacon</span>;
  return (
    <div className={lockup({size})}>
      {failedId !== logo.id && (
        <img
          key={logo.id}
          src={logo.small}
          srcSet={`${logo.small} 1x, ${logo.large} 2x`}
          alt=""
          width={MARK_PX[size]}
          height={MARK_PX[size]}
          decoding="async"
          draggable={false}
          className={mark({size})}
          onError={() => setFailedId(logo.id)}
        />
      )}
      <span className={orgName({size})} title={size === 'M' ? name : undefined}>
        {name}
      </span>
    </div>
  );
}
