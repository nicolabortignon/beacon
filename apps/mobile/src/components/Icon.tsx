// Beacon's first outline icons, drawn for this app on a 20px grid with a 1.5px stroke and round
// caps (Spectrum 2's icon rules). The filled variant marks the selected tab.

import type { ColorValue } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

export type IconName =
  | 'home'
  | 'groups'
  | 'chat'
  | 'notifications'
  | 'me'
  | 'check'
  | 'people'
  | 'search'
  | 'devices'
  | 'computer'
  | 'edit'
  | 'mail'
  | 'compose'
  | 'more'
  | 'plus'
  | 'pin'
  | 'globe'
  | 'lock'
  | 'hidden'
  | 'archive'
  | 'bold'
  | 'italic'
  | 'list'
  | 'listNumbered'
  | 'heading'
  | 'quote'
  | 'code'
  | 'link'
  | 'checkmark'
  | 'options'
  | 'bookmark'
  | 'muted';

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
      {name === 'search' && (
        // A magnifier: search Beacon.
        <>
          <Circle cx={8.75} cy={8.75} r={5} />
          <Path d="m12.5 12.5 4 4" />
        </>
      )}
      {name === 'compose' && (
        // A pencil over a page: write a post.
        <>
          <Path d="M9.25 4.25h-4a1.5 1.5 0 0 0-1.5 1.5v9a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5v-4" />
          <Path d="M14.35 3.4a1.45 1.45 0 0 1 2.05 2.05L10.25 11.6l-2.75.7.7-2.75Z" />
        </>
      )}
      {name === 'more' && (
        <>
          <Circle cx={4.75} cy={10} r={1.25} fill={color} stroke="none" />
          <Circle cx={10} cy={10} r={1.25} fill={color} stroke="none" />
          <Circle cx={15.25} cy={10} r={1.25} fill={color} stroke="none" />
        </>
      )}
      {name === 'plus' && <Path d="M10 4.25v11.5M4.25 10h11.5" />}
      {name === 'pin' && (
        <>
          <Path fill={fill} d="M7.5 3.25h5l-.75 4.5 2.75 3H5.5l2.75-3Z" />
          <Path d="M10 10.75v6" />
        </>
      )}
      {name === 'globe' && (
        <>
          <Circle cx={10} cy={10} r={7.25} />
          <Path d="M2.75 10h14.5M10 2.75c1.9 2 2.9 4.4 2.9 7.25S11.9 15.25 10 17.25C8.1 15.25 7.1 12.85 7.1 10S8.1 4.75 10 2.75Z" />
        </>
      )}
      {name === 'lock' && (
        <>
          <Path fill={fill} d="M5.75 8.75h8.5a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-8.5a1 1 0 0 1-1-1v-6.5a1 1 0 0 1 1-1Z" />
          <Path d="M7 8.75v-2a3 3 0 0 1 6 0v2" />
        </>
      )}
      {name === 'hidden' && (
        // An eye with a stroke through it: secret groups can't be found.
        <>
          <Path d="M2.75 10S5.25 5.25 10 5.25 17.25 10 17.25 10 14.75 14.75 10 14.75 2.75 10 2.75 10Z" />
          <Circle cx={10} cy={10} r={2.25} />
          <Path d="m3.75 3.75 12.5 12.5" />
        </>
      )}
      {name === 'archive' && (
        <>
          <Path d="M3.25 4.75h13.5v3H3.25Z" />
          <Path d="M4.5 7.75v7.5a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-7.5M8.25 10.75h3.5" />
        </>
      )}
      {name === 'bold' && <Path strokeWidth={2} d="M6.5 4.25h4.25a2.75 2.75 0 0 1 0 5.5H6.5Zm0 5.5h5a3 3 0 0 1 0 6h-5Z" />}
      {name === 'italic' && <Path d="M9 4.25h6M5 15.75h6M12 4.25l-4 11.5" />}
      {name === 'list' && (
        <>
          <Circle cx={4.5} cy={5.5} r={1} fill={color} stroke="none" />
          <Circle cx={4.5} cy={10} r={1} fill={color} stroke="none" />
          <Circle cx={4.5} cy={14.5} r={1} fill={color} stroke="none" />
          <Path d="M8 5.5h8.5M8 10h8.5M8 14.5h8.5" />
        </>
      )}
      {/* 1, 2 and 3 beside three lines, for Numbered list. */}
      {name === 'listNumbered' && (
        <>
          <Path strokeWidth={1.25} d="M3.75 4.1 4.9 3.5v4M3.5 9.1a1.1 1.1 0 0 1 2.15.35c0 .95-2.15 1.6-2.15 2.55h2.25M3.55 13.35a1.05 1.05 0 0 1 2.05.3c0 .55-.45.95-1.05.95.6 0 1.05.4 1.05.95a1.05 1.05 0 0 1-2.05.3" />
          <Path d="M8.5 5.5h8M8.5 10h8M8.5 14.5h8" />
        </>
      )}
      {/* An H, for Text style. */}
      {name === 'heading' && <Path d="M5.25 4.25v11.5M14.75 4.25v11.5M5.25 10h9.5" />}
      {name === 'quote' && <Path d="M4.5 4.5v11M8.25 6.25h7.5M8.25 10h7.5M8.25 13.75h5" />}
      {name === 'code' && <Path d="M7 5.75 2.75 10 7 14.25M13 5.75 17.25 10 13 14.25" />}
      {name === 'checkmark' && <Path strokeWidth={2} d="m4.75 10.25 3.5 3.5 7-7.5" />}
      {name === 'link' && (
        <Path d="M8.75 11.25a3 3 0 0 0 4.25 0l2.5-2.5a3 3 0 0 0-4.25-4.25l-.6.6M11.25 8.75a3 3 0 0 0-4.25 0l-2.5 2.5a3 3 0 0 0 4.25 4.25l.6-.6" />
      )}
      {/* Sliders, for Options. */}
      {name === 'options' && (
        <>
          <Path d="M3.25 5.25h2.5M9.25 5.25h7.5M3.25 10h7.5M14.25 10h2.5M3.25 14.75h4M10.75 14.75h6" />
          <Circle fill={fill} cx={7.5} cy={5.25} r={1.75} />
          <Circle fill={fill} cx={12.5} cy={10} r={1.75} />
          <Circle fill={fill} cx={9} cy={14.75} r={1.75} />
        </>
      )}
      {name === 'bookmark' && <Path fill={fill} d="M5.5 3.25h9a.75.75 0 0 1 .75.75v12.75L10 13.25l-5.25 3.5V4a.75.75 0 0 1 .75-.75Z" />}
      {name === 'muted' && (
        // A speaker with a cross beside it: a muted post tells the person nothing.
        <>
          <Path fill={fill} d="M3.25 7.75h2.5l4-3.5v11.5l-4-3.5h-2.5a.5.5 0 0 1-.5-.5v-3.5a.5.5 0 0 1 .5-.5Z" />
          <Path d="m12.75 7.75 4.5 4.5M17.25 7.75l-4.5 4.5" />
        </>
      )}
    </Svg>
  );
}
