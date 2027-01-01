// Icons for comments, reactions, seen-by and polls, drawn like components/Icon.tsx: a 20px grid, a
// 1.5px stroke and round caps (Spectrum 2's icon rules). Kept apart from Icon.tsx so the media track
// can add its own icons there without the two colliding.

import type { ColorValue } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

export type EngagementIconName = 'like' | 'comment' | 'send' | 'close' | 'poll' | 'seen' | 'reply';

export interface EngagementIconProps {
  name: EngagementIconName;
  color: ColorValue;
  size?: number;
}

export function EngagementIcon({ name, color, size = 20 }: EngagementIconProps) {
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
      {name === 'like' && (
        // A raised thumb: the Like reaction before the person has reacted.
        <>
          <Path d="M6.25 8.75h-2.5a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.5Z" />
          <Path d="M6.25 8.75 9.5 3.25c1.2 0 2 .9 2 2v2.5h3.9a1.75 1.75 0 0 1 1.72 2.07l-1.05 5.5a1.75 1.75 0 0 1-1.72 1.43H6.25Z" />
        </>
      )}
      {name === 'comment' && (
        <Path d="M4.75 3.75h10.5a1.75 1.75 0 0 1 1.75 1.75v6.75A1.75 1.75 0 0 1 15.25 14H9.5l-3.75 3v-3h-1A1.75 1.75 0 0 1 3 12.25V5.5a1.75 1.75 0 0 1 1.75-1.75Z" />
      )}
      {name === 'send' && (
        // An arrow pointing up out of a circle's place: send.
        <>
          <Path d="M10 16.25V3.75" />
          <Path d="m4.75 9 5.25-5.25L15.25 9" />
        </>
      )}
      {name === 'close' && <Path d="m5.25 5.25 9.5 9.5M14.75 5.25l-9.5 9.5" />}
      {name === 'poll' && (
        // Three bars of different lengths: a poll's results.
        <>
          <Path d="M3.75 5h8.5M3.75 10h12.5M3.75 15h5.5" strokeWidth={2.5} />
        </>
      )}
      {name === 'seen' && (
        <>
          <Path d="M2.75 10S5.25 5.25 10 5.25 17.25 10 17.25 10 14.75 14.75 10 14.75 2.75 10 2.75 10Z" />
          <Circle cx={10} cy={10} r={2.25} />
        </>
      )}
      {name === 'reply' && <Path d="M8 5 3.75 9.25 8 13.5M4 9.25h7.25a5 5 0 0 1 5 5v1" />}
    </Svg>
  );
}
