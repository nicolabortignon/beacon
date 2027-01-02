import {type HighlightedText as Highlighted, highlightSegments} from '@beacon/core';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {Fragment} from 'react';

// Yellow 400, which follows the colour scheme: bright in light, a brown that still stands out from
// the dark surface (1.4:1 against it, where yellow-subtle's 1.1:1 almost vanished), with the text
// above 7:1 on it in both. Bold as well, so a match never relies on colour alone. The system's own
// highlight in forced colours.
const mark = style({
  backgroundColor: {default: 'yellow-400', forcedColors: 'Mark'},
  color: 'auto',
  fontWeight: 'bold',
  borderRadius: 'sm'
});

/**
 * Plain text with the parts the search matched marked. The text is only ever text: the server
 * sends no HTML, and a snippet quoting markup or Markdown shows it as written.
 */
export function HighlightedText({value}: {value: Highlighted}) {
  return (
    <>
      {highlightSegments(value).map((segment, index) =>
        segment.highlighted ? (
          <mark key={index} className={mark}>
            {segment.text}
          </mark>
        ) : (
          // Bare text, so the pieces read as one string (a link's name included).
          <Fragment key={index}>{segment.text}</Fragment>
        )
      )}
    </>
  );
}
