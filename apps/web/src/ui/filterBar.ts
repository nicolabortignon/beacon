/**
 * A row of filters above a list or a table (Admin › People and Groups): S2 fields with their labels
 * on top, side by side while they fit, then wrapping. S2 1.9.0 has no filter bar, so it's a flex
 * row from the style macro.
 *
 * Lined up by their tops, so the labels share a line and the fields the next, whatever help text a
 * field has under it. Lined up by their bottoms, a search field's help text pushed the pickers
 * beside it below its field: 24px, and 39px where the help text wrapped.
 */
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};

export const filterBar = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'start',
  gap: 16
});

/**
 * Controls in a filter row without a label of their own (checkboxes, Clear filters), level with
 * the fields beside them. Above them, the room an S2 field's label takes, as S2's Field works it
 * out: a line of its `ui` font, then half of what that line leaves of the 32px field (the label's
 * gap, S2's `centerPadding`). Then they're centred on a field's height.
 */
export const besideFields = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 16,
  fontSize: 'ui',
  lineHeight: 'ui',
  '--field-height': {type: 'height', value: 32},
  boxSizing: 'content-box',
  minHeight: '--field-height',
  paddingTop: '[calc((var(--field-height) + 1lh) / 2)]'
});
