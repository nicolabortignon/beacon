import {type HighlightedText as Highlighted, highlightSegments} from '@beacon/core';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {Fragment} from 'react';

// A subtle yellow that follows the colour scheme; the system's own highlight in forced colours.
const mark = style({
  backgroundColor: {default: 'yellow-subtle', forcedColors: 'Mark'},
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
