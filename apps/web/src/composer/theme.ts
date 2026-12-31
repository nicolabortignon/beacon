import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {EditorThemeClasses} from 'lexical';

// How the composer shows what's being written: as close as it can to how the post will read
// (see posts/BeaconMarkdown.tsx), with code in Geist Mono at 12px.

const inlineCode = style({
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  paddingX: 4,
  borderRadius: 'sm',
  backgroundColor: 'gray-100'
});

export const composerTheme: EditorThemeClasses & {mention: string} = {
  paragraph: style({margin: 0}),
  heading: {
    h1: style({font: 'title-xl', color: 'heading', margin: 0}),
    h2: style({font: 'title-lg', color: 'heading', margin: 0}),
    h3: style({font: 'title', color: 'heading', margin: 0}),
    // Lower levels become level 3 as they arrive; until then they look like it.
    h4: style({font: 'title', color: 'heading', margin: 0}),
    h5: style({font: 'title', color: 'heading', margin: 0}),
    h6: style({font: 'title', color: 'heading', margin: 0})
  },
  quote: style({
    margin: 0,
    paddingStart: 12,
    borderStartWidth: 4,
    borderTopWidth: 0,
    borderBottomWidth: 0,
    borderEndWidth: 0,
    borderStyle: 'solid',
    borderColor: 'gray-300',
    color: 'gray-800'
  }),
  list: {
    ul: style({margin: 0, paddingStart: 24}),
    ol: style({margin: 0, paddingStart: 24}),
    nested: {listitem: style({listStyleType: 'none'})}
  },
  link: style({color: 'accent', textDecoration: 'underline'}),
  code: style({
    display: 'block',
    margin: 0,
    padding: 12,
    borderRadius: 'default',
    backgroundColor: 'gray-100',
    fontFamily: '--beacon-font-mono',
    fontSize: '[12px]',
    lineHeight: '[18px]',
    whiteSpace: 'pre-wrap'
  }),
  hr: style({
    height: 1,
    marginY: 8,
    borderStyle: 'none',
    backgroundColor: 'gray-300'
  }),
  text: {
    bold: style({fontWeight: 'bold'}),
    italic: style({fontStyle: 'italic'}),
    strikethrough: style({textDecoration: 'line-through'}),
    code: inlineCode
  },
  mention: style({color: 'accent', fontWeight: 'bold'})
};
