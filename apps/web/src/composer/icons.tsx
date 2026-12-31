import {createIcon} from '@react-spectrum/s2';
import type {SVGProps} from 'react';

// Two toolbar icons S2's set doesn't have, drawn on its 20px grid and coloured the same way.

function QuoteSvg(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width={20} height={20} viewBox="0 0 20 20" {...props}>
      <path
        fill="var(--iconPrimary, currentColor)"
        d="M4 6.5C4 5.67 4.67 5 5.5 5h2C8.33 5 9 5.67 9 6.5v2.75c0 2.9-1.2 4.9-3.6 5.95a.75.75 0 1 1-.6-1.38c1.4-.6 2.2-1.6 2.5-3.07H5.5C4.67 10.75 4 10.08 4 9.25V6.5Zm7 0c0-.83.67-1.5 1.5-1.5h2c.83 0 1.5.67 1.5 1.5v2.75c0 2.9-1.2 4.9-3.6 5.95a.75.75 0 1 1-.6-1.38c1.4-.6 2.2-1.6 2.5-3.07h-1.8c-.83 0-1.5-.67-1.5-1.5V6.5Z"
      />
    </svg>
  );
}

function CodeBlockSvg(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width={20} height={20} viewBox="0 0 20 20" {...props}>
      <path
        fill="var(--iconPrimary, currentColor)"
        d="M4.5 3h11A2.5 2.5 0 0 1 18 5.5v9a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 2 14.5v-9A2.5 2.5 0 0 1 4.5 3Zm0 1.5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1h-11Zm3.03 3.22a.75.75 0 0 1 0 1.06L6.31 10l1.22 1.22a.75.75 0 1 1-1.06 1.06l-1.75-1.75a.75.75 0 0 1 0-1.06l1.75-1.75a.75.75 0 0 1 1.06 0Zm4.94 0a.75.75 0 0 1 1.06 0l1.75 1.75a.75.75 0 0 1 0 1.06l-1.75 1.75a.75.75 0 1 1-1.06-1.06L13.69 10l-1.22-1.22a.75.75 0 0 1 0-1.06Z"
      />
    </svg>
  );
}

export const QuoteIcon = createIcon(QuoteSvg);
export const CodeBlockIcon = createIcon(CodeBlockSvg);
