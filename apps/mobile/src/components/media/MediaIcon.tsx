// Icons for attachments, files and the image viewer, drawn like components/Icon.tsx: a 20px grid,
// a 1.5px stroke and round caps (Spectrum 2's icon rules). Decorative: whatever shows one names
// its action or content itself.

import type { ColorValue } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import type { FileTypeIcon } from '@/lib/attachments/files';

export type MediaIconName =
  | FileTypeIcon
  | 'attach'
  | 'camera'
  | 'photos'
  | 'close'
  | 'alert'
  | 'retry'
  | 'chevronLeft'
  | 'chevronRight'
  | 'play'
  | 'pause'
  | 'share';

export interface MediaIconProps {
  name: MediaIconName;
  color: ColorValue;
  size?: number;
}

/** A page with a folded corner, the base of the file icons. */
const PAGE = 'M5 2.75h6.5l3.5 3.5v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-13.5a1 1 0 0 1 1-1Z';
const FOLD = 'M11.5 2.75v3.5H15';

export function MediaIcon({ name, color, size = 24 }: MediaIconProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke={color}
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {name === 'attach' && <Path d="m15.5 9.25-5.6 5.6a3.5 3.5 0 0 1-4.95-4.95l6.01-6.01a2.25 2.25 0 0 1 3.18 3.18l-5.9 5.9a1 1 0 0 1-1.41-1.41l5.37-5.37" />}
      {name === 'camera' && (
        <>
          <Path d="M3.25 6.75a1 1 0 0 1 1-1h2.5l1.5-2h3.5l1.5 2h2.5a1 1 0 0 1 1 1v8.5a1 1 0 0 1-1 1H4.25a1 1 0 0 1-1-1v-8.5Z" />
          <Circle cx={10} cy={10.75} r={2.75} />
        </>
      )}
      {(name === 'photos' || name === 'image') && (
        <>
          <Rect x={2.75} y={3.75} width={14.5} height={12.5} rx={1.5} />
          <Circle cx={7.25} cy={8} r={1.25} />
          <Path d="m3 14.5 4.25-4 3 2.75 2.5-2.25 4.25 3.75" />
        </>
      )}
      {name === 'close' && <Path d="m5.5 5.5 9 9m0-9-9 9" />}
      {name === 'alert' && (
        <>
          <Circle cx={10} cy={10} r={7.25} />
          <Path d="M10 6.25v4.5M10 13.5v.25" />
        </>
      )}
      {name === 'retry' && <Path d="M15.75 10a5.75 5.75 0 1 1-1.68-4.07M14.25 2.75v3.5h-3.5" />}
      {name === 'chevronLeft' && <Path d="m12.25 4.5-5.5 5.5 5.5 5.5" />}
      {name === 'chevronRight' && <Path d="m7.75 4.5 5.5 5.5-5.5 5.5" />}
      {name === 'play' && <Path d="M6.25 4.25v11.5l9.5-5.75-9.5-5.75Z" />}
      {name === 'pause' && <Path d="M7 4.5v11M13 4.5v11" />}
      {name === 'share' && <Path d="M10 2.75v9.5M6.5 6.25 10 2.75l3.5 3.5M6 9.25H5a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-6a1 1 0 0 0-1-1h-1" />}
      {(name === 'file' || name === 'pdf' || name === 'document' || name === 'text') && (
        <>
          <Path d={PAGE} />
          <Path d={FOLD} />
          {name === 'pdf' && <Path d="M7 12.75h6M7 15h4" />}
          {(name === 'document' || name === 'text') && <Path d="M7 9.75h6M7 12.25h6M7 14.75h3.5" />}
        </>
      )}
      {name === 'spreadsheet' && (
        <>
          <Rect x={3.25} y={3.25} width={13.5} height={13.5} rx={1} />
          <Path d="M3.25 8h13.5M3.25 12.5h13.5M8.25 3.25v13.5" />
        </>
      )}
      {name === 'presentation' && (
        <>
          <Path d="M2.75 3.75h14.5M3.75 3.75v8.5a1 1 0 0 0 1 1h10.5a1 1 0 0 0 1-1v-8.5M10 13.25v3.5M7.5 16.75h5" />
          <Path d="m7 10.25 2.25-2.5 1.75 1.5 2-2.5" />
        </>
      )}
      {name === 'archive' && (
        <>
          <Path d={PAGE} />
          <Path d="M9 2.75v1.5m1 1.5v1.5m-1 1.5v1.5m0 2.25h2v2.5H9v-2.5Z" />
        </>
      )}
      {name === 'video' && (
        <>
          <Rect x={2.75} y={5.25} width={10.5} height={9.5} rx={1.5} />
          <Path d="m13.25 9 4-2.5v7l-4-2.5" />
        </>
      )}
      {name === 'audio' && (
        <>
          <Path d="M7.75 14.5V4.25l8.5-1.5v10" />
          <Circle cx={5.75} cy={14.5} r={2} />
          <Circle cx={14.25} cy={12.75} r={2} />
        </>
      )}
    </Svg>
  );
}
