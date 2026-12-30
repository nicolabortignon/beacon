// Beacon's first outline icons, drawn for this app on a 20px grid with a 1.5px stroke and round
// caps (Spectrum 2's icon rules). The filled variant marks the selected tab.

import type { ColorValue } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

export type IconName = 'home' | 'groups' | 'chat' | 'notifications' | 'me' | 'check' | 'people' | 'devices' | 'computer' | 'edit' | 'mail';

export interface IconProps {
  name: IconName;
  color: ColorValue;
  size?: number;
  filled?: boolean;
}

export function Icon({ name, color, size = 24, filled = false }: IconProps) {
  const fill = filled ? color : 'none';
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
      {name === 'home' && (
        <Path fill={fill} d="M3.5 8.6 10 3.25l6.5 5.35v7.15a1 1 0 0 1-1 1h-3.25V12.5h-4.5v4.25H4.5a1 1 0 0 1-1-1V8.6Z" />
      )}
      {name === 'groups' && (
        <>
          <Circle fill={fill} cx={7.75} cy={7.25} r={2.75} />
          <Path fill={fill} d="M2.75 16.5c0-2.75 2.24-4.75 5-4.75s5 2 5 4.75Z" />
          <Path d="M12.4 4.7a2.5 2.5 0 1 1 1.35 4.6M14.75 11.9c1.55.45 2.5 1.95 2.5 3.85" />
        </>
      )}
      {name === 'chat' && (
        <Path
          fill={fill}
          d="M4.75 3.75h10.5a1.75 1.75 0 0 1 1.75 1.75v6.75A1.75 1.75 0 0 1 15.25 14H9.5l-3.75 3v-3h-1A1.75 1.75 0 0 1 3 12.25V5.5a1.75 1.75 0 0 1 1.75-1.75Z"
        />
      )}
      {name === 'notifications' && (
        <>
          <Path fill={fill} d="M10 3a4.75 4.75 0 0 0-4.75 4.75v2.9L3.9 13.6h12.2l-1.35-2.95v-2.9A4.75 4.75 0 0 0 10 3Z" />
          <Path d="M8.1 16.1a2 2 0 0 0 3.8 0" />
        </>
      )}
      {name === 'me' && (
        <>
          <Circle fill={fill} cx={10} cy={6.75} r={3.25} />
          <Path fill={fill} d="M3.75 17c.55-3.05 3.1-5.1 6.25-5.1s5.7 2.05 6.25 5.1Z" />
        </>
      )}
      {name === 'check' && (
        <>
          <Circle cx={10} cy={10} r={7.25} />
          <Path d="m6.75 10.25 2.25 2.25 4.25-4.75" />
        </>
      )}
      {name === 'people' && (
        // The directory: a contact card with binder tabs. Only drawn as an outline.
        <>
          <Path
            d="M6.25 3h8.5a1.5 1.5 0 0 1 1.5 1.5v11a1.5 1.5 0 0 1-1.5 1.5h-8.5a1.5 1.5 0 0 1-1.5-1.5v-11A1.5 1.5 0 0 1 6.25 3Z"
          />
          <Path d="M3.25 6.5h3M3.25 10h3M3.25 13.5h3" />
          <Circle cx={10.5} cy={8.25} r={2.25} />
          <Path d="M7.25 14.25c.45-1.7 1.7-2.75 3.25-2.75s2.8 1.05 3.25 2.75" />
        </>
      )}
      {name === 'devices' && (
        <>
          <Path fill={fill} d="M7 2.75h6a1.5 1.5 0 0 1 1.5 1.5v11.5a1.5 1.5 0 0 1-1.5 1.5H7a1.5 1.5 0 0 1-1.5-1.5V4.25A1.5 1.5 0 0 1 7 2.75Z" />
          <Path d="M9 14.5h2" />
        </>
      )}
      {name === 'computer' && (
        <>
          <Path fill={fill} d="M3.75 4h12.5a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H3.75a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z" />
          <Path d="M7.25 16.75h5.5M10 14v2.75" />
        </>
      )}
      {name === 'edit' && (
        <>
          <Path d="M12.9 3.85a1.75 1.75 0 0 1 2.5 0l.75.75a1.75 1.75 0 0 1 0 2.5L7.5 15.75l-3.75.75.75-3.75Z" />
          <Path d="m11.5 5.25 3.25 3.25" />
        </>
      )}
      {name === 'mail' && (
        <>
          <Path d="M3.75 4.75h12.5a1 1 0 0 1 1 1v8.5a1 1 0 0 1-1 1H3.75a1 1 0 0 1-1-1v-8.5a1 1 0 0 1 1-1Z" />
          <Path d="m3.25 5.5 6.75 5.25 6.75-5.25" />
        </>
      )}
    </Svg>
  );
}
