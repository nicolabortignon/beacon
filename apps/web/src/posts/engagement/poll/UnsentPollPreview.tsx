import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {UnsentPoll} from '../../../composer/poll/pollDraft';
import {metadataText} from '../styles';

const preview = style({display: 'flex', flexDirection: 'column', gap: 8});

const list = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  margin: 0,
  padding: 0,
  listStyleType: 'none'
});

const option = style({
  paddingX: 12,
  paddingY: 4,
  borderRadius: 'default',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-300',
  font: 'body',
  color: 'gray-800',
  overflowWrap: 'anywhere'
});

/** The poll of a post that isn't published yet: its options, kept with the post until it's sent. */
export function UnsentPollPreview({poll}: {poll: Pick<UnsentPoll, 'options' | 'multipleChoice'>}) {
  return (
    <div className={preview}>
      <ul aria-label="Poll options" className={list}>
        {poll.options.map((text, index) => (
          <li key={index} className={option}>
            {text}
          </li>
        ))}
      </ul>
      <span className={metadataText}>
        {poll.multipleChoice ? 'Poll · multiple answers allowed' : 'Poll'}
      </span>
    </div>
  );
}
