import {
  type ActiveToken,
  activeTokenAt,
  type HashtagCount,
  type UserSummary
} from '@beacon/core';
import {
  LexicalTypeaheadMenuPlugin,
  MenuOption,
  type MenuTextMatch
} from '@lexical/react/LexicalTypeaheadMenuPlugin';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {keepPreviousData, useQuery} from '@tanstack/react-query';
import {$createTextNode, type TextNode} from 'lexical';
import {type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Initials} from '../app/Initials';
import {accountsApi} from '../lib/accounts';
import {plural} from '../lib/format';
import {roleLine} from '../lib/people';
import {postsApi} from '../lib/posts';
import {$createMentionNode} from './MentionNode';
import {horizontalShift} from './typeaheadPlacement';

/** Suggestions asked for at a time. */
const SUGGESTIONS = 8;
/** Typing pauses this long before suggestions are fetched. */
const SUGGEST_DELAY_MS = 150;

type Suggestion =
  | {kind: 'mention'; person: UserSummary}
  | {kind: 'hashtag'; hashtag: HashtagCount};

class SuggestionOption extends MenuOption {
  readonly suggestion: Suggestion;
  constructor(suggestion: Suggestion) {
    super(
      suggestion.kind === 'mention' ? `@${suggestion.person.id}` : `#${suggestion.hashtag.tag}`
    );
    this.suggestion = suggestion;
  }
}

const anchor = style({zIndex: 3});

const menu = style({
  position: 'absolute',
  top: 24,
  insetStart: 0,
  width: 320,
  maxWidth: '[calc(100vw - 32px)]',
  maxHeight: 320,
  overflow: 'auto',
  margin: 0,
  padding: 4,
  listStyleType: 'none',
  borderRadius: 'lg',
  backgroundColor: 'elevated',
  boxShadow: 'elevated',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-200',
  boxSizing: 'border-box'
});

// As S2's menu items: the suggestion the arrow keys are on has focus in all but name
// (aria-activedescendant), so it gets the focus ring and a darker background, and system colours
// in forced-colours mode.
const option = style<{isSelected: boolean}>({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  paddingX: 8,
  paddingY: 4,
  borderRadius: 'default',
  cursor: 'default',
  font: 'ui',
  color: {default: 'neutral', forcedColors: {default: 'ButtonText', isSelected: 'HighlightText'}},
  backgroundColor: {
    default: 'transparent',
    isSelected: {default: 'gray-200', forcedColors: 'Highlight'}
  },
  outlineStyle: {default: 'none', isSelected: 'solid'},
  outlineColor: {default: 'focus-ring', forcedColors: 'Highlight'},
  outlineWidth: 2,
  outlineOffset: -2
});

const optionText = style({display: 'flex', flexDirection: 'column', minWidth: 0});

const metadata = style({
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: 'gray-700'
});

const visuallyHidden = style({
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap'
});

/** The value `value` had `delay` ms ago, once it stops changing. */
function useSettled<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

/**
 * Suggests people after `@` (`GET /users?q=`) and hashtags after `#` (`GET /hashtags?q=`).
 * The arrow keys move through the suggestions, Enter or Tab picks one and Escape closes them;
 * screen readers hear how many there are. A person becomes a mention; a hashtag is written out.
 */
export function TypeaheadPlugin() {
  const [token, setToken] = useState<{kind: 'mention' | 'hashtag'; query: string} | null>(null);
  const settled = useSettled(token, SUGGEST_DELAY_MS);

  const people = useQuery({
    queryKey: ['users', 'directory', 'mention', settled?.query ?? ''],
    queryFn: ({signal}) =>
      accountsApi.directory({q: settled?.query || undefined, limit: SUGGESTIONS}, signal),
    enabled: settled?.kind === 'mention',
    placeholderData: keepPreviousData,
    staleTime: 30_000
  });
  const hashtags = useQuery({
    queryKey: ['hashtags', 'suggest', settled?.query ?? ''],
    queryFn: ({signal}) =>
      postsApi.hashtags({q: settled?.query ?? '', limit: SUGGESTIONS}, signal),
    enabled: settled?.kind === 'hashtag',
    placeholderData: keepPreviousData,
    staleTime: 30_000
  });

  const options = useMemo(() => {
    if (token?.kind === 'mention') {
      return (people.data?.items ?? []).map(
        person => new SuggestionOption({kind: 'mention', person})
      );
    }
    if (token?.kind === 'hashtag') {
      return (hashtags.data?.items ?? []).map(
        hashtag => new SuggestionOption({kind: 'hashtag', hashtag})
      );
    }
    return [];
  }, [token?.kind, people.data, hashtags.data]);

  // The plugin asks the trigger for a match, then reports its query: the kind of token comes
  // from the trigger's last answer.
  const lastToken = useRef<ActiveToken | null>(null);
  const triggerFn = useCallback((text: string): MenuTextMatch | null => {
    const found = activeTokenAt(text, text.length);
    lastToken.current = found;
    if (!found) return null;
    return {
      leadOffset: found.start,
      matchingString: found.query,
      replaceableString: text.slice(found.start)
    };
  }, []);

  const onQueryChange = useCallback((query: string | null) => {
    const found = lastToken.current;
    setToken(query === null || !found ? null : {kind: found.kind, query});
  }, []);

  // The suggestion the reader moved to with the arrow keys, to announce it; reset with each new
  // list, which is announced by its size instead.
  const [highlighted, setHighlighted] = useState<number | null>(null);
  useEffect(() => setHighlighted(null), [options]);

  const onSelectOption = useCallback(
    (
      selected: SuggestionOption,
      textNodeContainingQuery: TextNode | null,
      closeMenu: () => void
    ) => {
      const {suggestion} = selected;
      if (suggestion.kind === 'mention') {
        const mention = $createMentionNode(suggestion.person.displayName, suggestion.person.id);
        if (textNodeContainingQuery) textNodeContainingQuery.replace(mention);
        const space = $createTextNode(' ');
        mention.insertAfter(space);
        space.select(1, 1);
      } else {
        const hashtag = $createTextNode(`#${suggestion.hashtag.tag} `);
        if (textNodeContainingQuery) textNodeContainingQuery.replace(hashtag);
        hashtag.select();
      }
      closeMenu();
    },
    []
  );

  const isLoading = token?.kind === 'mention' ? people.isFetching : hashtags.isFetching;
  const active = highlighted === null ? undefined : options[highlighted];
  const announcement =
    token === null || isLoading
      ? ''
      : active
        ? `${describe(active.suggestion)}, ${(highlighted ?? 0) + 1} of ${options.length}`
        : token.kind === 'mention'
        ? options.length > 0
          ? `${plural(options.length, 'person', 'people')} found. Use the arrow keys to choose.`
          : 'No people found.'
        : options.length > 0
          ? `${plural(options.length, 'hashtag', 'hashtags')} found. Use the arrow keys to choose.`
          : 'No hashtags found.';

  return (
    <>
      <div role="status" className={visuallyHidden}>
        {announcement}
      </div>
      <LexicalTypeaheadMenuPlugin<SuggestionOption>
        options={options}
        triggerFn={triggerFn}
        onQueryChange={onQueryChange}
        onSelectOption={onSelectOption}
        anchorClassName={anchor}
        menuRenderFn={(
          anchorElementRef,
          {selectedIndex, selectOptionAndCleanUp, setHighlightedIndex}
        ) =>
          anchorElementRef.current && token && options.length > 0 ? (
            <SuggestionList
              container={anchorElementRef.current}
              label={token.kind === 'mention' ? 'Suggested people' : 'Suggested hashtags'}
              selectedIndex={selectedIndex}
              onHighlight={setHighlighted}>
              {options.map((item, index) => (
                <li
                  key={item.key}
                  id={`typeahead-item-${index}`}
                  ref={item.setRefElement}
                  role="option"
                  aria-selected={selectedIndex === index}
                  tabIndex={-1}
                  className={option({isSelected: selectedIndex === index})}
                  onMouseEnter={() => setHighlightedIndex(index)}
                  onClick={() => {
                    setHighlightedIndex(index);
                    selectOptionAndCleanUp(item);
                  }}>
                  <SuggestionContent suggestion={item.suggestion} />
                </li>
              ))}
            </SuggestionList>
          ) : null
        }
      />
    </>
  );
}

/**
 * The suggestions, in the container Lexical positions next to the caret. That container is the
 * listbox the editor's aria-controls and aria-activedescendant point into; Lexical names it
 * "Typeahead menu" when it adds it to the page, in an effect that runs after this one.
 */
function SuggestionList({
  container,
  label,
  selectedIndex,
  onHighlight,
  children
}: {
  container: HTMLElement;
  label: string;
  selectedIndex: number | null;
  /** Called when the reader moves the highlight (not when the list opens). */
  onHighlight: (index: number) => void;
  children: ReactNode;
}) {
  useEffect(() => {
    queueMicrotask(() => container.setAttribute('aria-label', label));
  }, [container, label]);
  const opened = useRef(false);
  useEffect(() => {
    if (!opened.current) {
      opened.current = true;
      return;
    }
    if (selectedIndex !== null) onHighlight(selectedIndex);
  }, [selectedIndex, onHighlight]);
  // Kept on screen after every render: the caret, and so the container, can move.
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    element.style.translate = '';
    const shift = horizontalShift(
      element.getBoundingClientRect(),
      document.documentElement.clientWidth
    );
    if (shift !== 0) element.style.translate = `${shift}px 0`;
  });
  return createPortal(
    <ul ref={list} className={menu} role="presentation">
      {children}
    </ul>,
    container
  );
}

/** A suggestion as screen readers hear it: "Maya Lindqvist, Chief Operating Officer". */
function describe(suggestion: Suggestion): string {
  if (suggestion.kind === 'mention') {
    const role = roleLine(suggestion.person);
    return role ? `${suggestion.person.displayName}, ${role}` : suggestion.person.displayName;
  }
  const {hashtag} = suggestion;
  return `#${hashtag.tag}, ${plural(hashtag.postCount, 'post', 'posts')}`;
}

function SuggestionContent({suggestion}: {suggestion: Suggestion}) {
  if (suggestion.kind === 'mention') {
    const {person} = suggestion;
    return (
      <>
        <Initials name={person.displayName} id={person.id} />
        <span className={optionText}>
          <span>{person.displayName}</span>
          {roleLine(person) && <span className={metadata}>{roleLine(person)}</span>}
        </span>
      </>
    );
  }
  const {hashtag} = suggestion;
  return (
    <span className={optionText}>
      <span>{`#${hashtag.tag}`}</span>
      <span className={metadata}>{plural(hashtag.postCount, 'post', 'posts')}</span>
    </span>
  );
}
