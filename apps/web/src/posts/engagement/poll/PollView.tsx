import type {Poll, PollOption, Post} from '@beacon/core';
import {
  ActionButton,
  Button,
  Checkbox,
  CheckboxGroup,
  Content,
  Dialog,
  DialogTrigger,
  Heading,
  InlineAlert,
  Radio,
  RadioGroup,
  Text
} from '@react-spectrum/s2';
import CheckmarkCircleIcon from '@react-spectrum/s2/icons/CheckmarkCircle';
import {iconStyle, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useEffect, useId, useRef, useState} from 'react';
import {Button as AriaButton} from 'react-aria-components';
import {engagementApi} from '../../../lib/engagementApi';
import {errorMessage} from '../../../lib/errors';
import {formatRelativeTime, plural} from '../../../lib/format';
import {problemOf} from '../../../lib/http';
import {PeopleList} from '../PeopleList';
import {announce} from '../../../ui/announce';
import {writeOverFetches} from '../cacheWrites';
import {patchCachedPost, postFilters} from '../postCache';
import {metadataButton, metadataText, visuallyHidden} from '../styles';
import {useNow} from '../useNow';
import {isPollClosed, pollSummary, votePercent} from './pollFormat';

const poll = style({display: 'flex', flexDirection: 'column', gap: 12});

const results = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  margin: 0,
  padding: 0,
  listStyleType: 'none'
});

const resultLine = style({display: 'flex', alignItems: 'center', gap: 8});

const answer = style({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  flexGrow: 1,
  minWidth: 0,
  font: 'body',
  color: 'body',
  overflowWrap: 'anywhere'
});

const track = style({
  height: 8,
  marginTop: 4,
  borderRadius: 'full',
  backgroundColor: 'gray-200',
  overflow: 'hidden'
});

// Neutral, except the reader's own choices (grey selection, as the design asks).
const fill = style<{isChosen: boolean}>({
  height: 'full',
  borderRadius: 'full',
  backgroundColor: {default: 'gray-500', isChosen: 'gray-800', forcedColors: 'Highlight'}
});

const footer = style({display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8});

const buttons = style({display: 'flex', gap: 8});

export interface PollViewProps {
  post: Pick<Post, 'id'>;
  poll: Poll;
  /** The element holding the post's body, which is the poll's question. */
  questionId?: string;
}

/**
 * A post's poll. Before voting: its answers as radio buttons (or checkboxes, when several may be
 * chosen) and Vote. After voting, or once it's closed, or for people who can't vote: each answer's
 * share and count (the count lists who voted), the reader's choices marked, with Change vote and
 * Withdraw vote while it's open. Under it: how many voted, and when it closes.
 */
export function PollView({post, poll: current, questionId}: PollViewProps) {
  const queryClient = useQueryClient();
  const now = useNow(30_000);
  const [isChanging, setChanging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const closed = isPollClosed(current, now);
  const voted = current.viewerVotes.length > 0;
  const canVote = current.viewer.canVote && !closed;
  const showForm = canVote && (!voted || isChanging);

  // The button pressed goes away as the poll changes between its form and its results, so focus
  // follows: to the reader's answer in the form, to Change vote, or to the poll itself.
  const rootRef = useRef<HTMLDivElement>(null);
  const changeId = useId();
  const [focusTo, setFocusTo] = useState<'form' | 'results' | null>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (focusTo === null || !root || (focusTo === 'form') !== showForm) return;
    setFocusTo(null);
    // Unless the reader has moved on meanwhile.
    const active = document.activeElement;
    if (active && active !== document.body && !root.contains(active)) return;
    const target =
      focusTo === 'form'
        ? (root.querySelector<HTMLElement>('input:checked') ?? root.querySelector('input'))
        : document.getElementById(changeId);
    (target ?? root).focus();
  }, [focusTo, showForm, changeId]);

  // A refresh of the post already on its way would bring the poll back as it was.
  const store = (next: Poll) =>
    writeOverFetches(queryClient, postFilters(post.id), () =>
      patchCachedPost(queryClient, post.id, cached => ({...cached, poll: next}))
    );

  function refused(reason: unknown) {
    if (problemOf(reason)?.code === 'poll_closed') {
      setChanging(false);
      setFocusTo('results');
      setError('This poll has closed, so votes can’t change.');
      void store({...current, closedAt: current.closedAt ?? new Date().toISOString()});
      return;
    }
    setError(
      `Your vote wasn’t saved. ${errorMessage(reason, {
        group_archived: 'The group has been archived, so nobody can vote in it.',
        forbidden: 'Only members of the group can vote.',
        not_found: 'It may have been deleted.'
      })}`
    );
  }

  const vote = useMutation({
    mutationFn: (optionIds: string[]) => engagementApi.vote(post.id, optionIds),
    onSuccess: async next => {
      await store(next);
      setChanging(false);
      setFocusTo('results');
      setError(null);
      announce('Vote saved.');
    },
    onError: refused
  });
  const withdraw = useMutation({
    mutationFn: () => engagementApi.withdrawVote(post.id),
    onSuccess: async next => {
      await store(next);
      setFocusTo('form');
      setError(null);
      announce('Vote withdrawn.');
    },
    onError: refused
  });

  return (
    // Focusable only from code: where focus goes when nothing nearer is left to press.
    <div ref={rootRef} tabIndex={-1} className={poll}>
      {showForm ? (
        <VoteForm
          poll={current}
          questionId={questionId}
          isPending={vote.isPending}
          onVote={optionIds => vote.mutate(optionIds)}
          onCancel={
            isChanging
              ? () => {
                  setChanging(false);
                  setFocusTo('results');
                }
              : undefined
          }
        />
      ) : (
        <Results postId={post.id} poll={current} />
      )}
      <div className={footer}>
        <span className={metadataText}>{pollSummary(current, now)}</span>
        {!showForm && voted && canVote && (
          <>
            <ActionButton
              id={changeId}
              isQuiet
              onPress={() => {
                setChanging(true);
                setFocusTo('form');
              }}>
              <Text>Change vote</Text>
            </ActionButton>
            <ActionButton
              isQuiet
              isPending={withdraw.isPending}
              onPress={() => withdraw.mutate()}>
              <Text>Withdraw vote</Text>
            </ActionButton>
          </>
        )}
      </div>
      {error && (
        <InlineAlert variant="negative">
          <Content>{error}</Content>
        </InlineAlert>
      )}
    </div>
  );
}

function VoteForm({
  poll: current,
  questionId,
  isPending,
  onVote,
  onCancel
}: {
  poll: Poll;
  questionId?: string;
  isPending: boolean;
  onVote: (optionIds: string[]) => void;
  onCancel?: () => void;
}) {
  const [single, setSingle] = useState<string | null>(current.viewerVotes[0] ?? null);
  const [several, setSeveral] = useState<string[]>(current.viewerVotes);
  const chosen = current.multipleChoice ? several : single ? [single] : [];
  const labelling = questionId ? {'aria-labelledby': questionId} : {'aria-label': 'Poll'};
  return (
    <>
      {current.multipleChoice ? (
        <CheckboxGroup
          {...labelling}
          description="Choose one or more."
          value={several}
          onChange={setSeveral}>
          {current.options.map(option => (
            <Checkbox key={option.id} value={option.id}>
              {option.text}
            </Checkbox>
          ))}
        </CheckboxGroup>
      ) : (
        <RadioGroup {...labelling} value={single} onChange={setSingle}>
          {current.options.map(option => (
            <Radio key={option.id} value={option.id}>
              {option.text}
            </Radio>
          ))}
        </RadioGroup>
      )}
      <div className={buttons}>
        <Button
          variant="secondary"
          isDisabled={chosen.length === 0}
          isPending={isPending}
          onPress={() => onVote(chosen)}>
          Vote
        </Button>
        {onCancel && (
          <Button variant="secondary" fillStyle="outline" onPress={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </>
  );
}

function Results({postId, poll: current}: {postId: string; poll: Poll}) {
  return (
    <ul aria-label="Results" className={results}>
      {current.options.map(option => {
        const isChosen = current.viewerVotes.includes(option.id);
        const percent = votePercent(option.voteCount, current.voterCount);
        return (
          <li key={option.id}>
            <div className={resultLine}>
              <span className={answer}>
                {option.text}
                {isChosen && (
                  <>
                    <CheckmarkCircleIcon
                      aria-hidden="true"
                      styles={iconStyle({size: 'S', color: 'neutral'})}
                    />
                    <span className={visuallyHidden}>, your vote</span>
                  </>
                )}
              </span>
              <span className={metadataText}>{`${percent}%`}</span>
              <Voters postId={postId} option={option} />
            </div>
            <div aria-hidden="true" className={track}>
              <div className={fill({isChosen})} style={{width: `${percent}%`}} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** An answer's vote count, which lists who voted for it. */
function Voters({postId, option}: {postId: string; option: PollOption}) {
  const count = plural(option.voteCount, 'vote', 'votes');
  if (option.voteCount === 0) return <span className={metadataText}>{count}</span>;
  return (
    <DialogTrigger>
      <AriaButton
        aria-label={`${count} for ${option.text}`}
        className={renderProps => metadataButton(renderProps)}>
        {count}
      </AriaButton>
      <Dialog isDismissible size="M">
        <Heading slot="title">{`Who voted for “${option.text}”`}</Heading>
        <Content>
          <PeopleList
            label={`People who voted for ${option.text}`}
            queryKey={['poll-voters', postId, option.id]}
            fetchPage={(cursor, signal) =>
              engagementApi.voters(postId, option.id, {cursor}, signal)
            }
            person={voter => voter.user}
            detail={voter => (
              <time dateTime={voter.votedAt} className={metadataText}>
                {formatRelativeTime(voter.votedAt)}
              </time>
            )}
            empty="Nobody has voted for this yet."
          />
        </Content>
      </Dialog>
    </DialogTrigger>
  );
}
