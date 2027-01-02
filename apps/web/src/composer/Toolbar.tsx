import {$createCodeNode, $isCodeNode} from '@lexical/code-core';
import {$createLinkNode, $isLinkNode, TOGGLE_LINK_COMMAND} from '@lexical/link';
import {
  $isListNode,
  INSERT_ORDERED_LIST_COMMAND,
  INSERT_UNORDERED_LIST_COMMAND,
  REMOVE_LIST_COMMAND
} from '@lexical/list';
import {useLexicalComposerContext} from '@lexical/react/LexicalComposerContext';
import {
  $createHeadingNode,
  $createQuoteNode,
  $isHeadingNode,
  $isQuoteNode
} from '@lexical/rich-text';
import {$setBlocksType} from '@lexical/selection';
import {$findMatchingParent} from '@lexical/utils';
import {
  ActionButton,
  Button,
  ButtonGroup,
  DialogTrigger,
  Divider,
  Form,
  Picker,
  PickerItem,
  Popover,
  TextField,
  ToggleButton,
  Tooltip,
  TooltipTrigger
} from '@react-spectrum/s2';
import CodeIcon from '@react-spectrum/s2/icons/Code';
import LinkIcon from '@react-spectrum/s2/icons/Link';
import ListBulletedIcon from '@react-spectrum/s2/icons/ListBulleted';
import ListNumberedIcon from '@react-spectrum/s2/icons/ListNumbered';
import TextBoldIcon from '@react-spectrum/s2/icons/TextBold';
import TextItalicIcon from '@react-spectrum/s2/icons/TextItalic';
import TextStrikeThroughIcon from '@react-spectrum/s2/icons/TextStrikeThrough';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {
  $createParagraphNode,
  $createTextNode,
  $getSelection,
  $insertNodes,
  $isRangeSelection,
  $setSelection,
  type BaseSelection,
  COMMAND_PRIORITY_LOW,
  FORMAT_TEXT_COMMAND,
  type LexicalEditor,
  type LexicalNode,
  mergeRegister,
  SELECTION_CHANGE_COMMAND,
  type TextFormatType
} from 'lexical';
import {type FormEvent, type Key, type ReactNode, useCallback, useEffect, useState} from 'react';
import {Toolbar as AriaToolbar} from 'react-aria-components';
import {shortcut, toolbar} from './frame';
import {CodeBlockIcon, QuoteIcon} from './icons';
import {InsertImageButton} from './images/InsertImageButton';

/** Link destinations the composer accepts (the renderer links nothing else). */
export function isAllowedUrl(url: string): boolean {
  return /^(?:https?:\/\/\S+|mailto:\S+@\S+)$/i.test(url.trim());
}


/**
 * Back to the text, with the selection it had. Lexical restores the selection, which browsers
 * follow with focus; focusing the editor as well makes sure focus arrives everywhere.
 */
export function refocus(editor: LexicalEditor) {
  editor.focus();
  editor.getRootElement()?.focus({preventScroll: true});
}

/** Headings 1 to 3: Beacon Markdown renders 4 to 6 as 3, so the editor offers no more. */
const HEADINGS = ['h1', 'h2', 'h3'] as const;
type HeadingTag = (typeof HEADINGS)[number];

type Block = 'paragraph' | HeadingTag | 'bullet' | 'number' | 'quote' | 'code' | 'other';

/** The text styles the toolbar's picker offers, in order: a paragraph and headings 1 to 3. */
const TEXT_STYLES: ReadonlyArray<{id: 'paragraph' | HeadingTag; name: string}> = [
  {id: 'paragraph', name: 'Paragraph'},
  {id: 'h1', name: 'Heading 1'},
  {id: 'h2', name: 'Heading 2'},
  {id: 'h3', name: 'Heading 3'}
];

function isHeadingTag(value: unknown): value is HeadingTag {
  return (HEADINGS as readonly unknown[]).includes(value);
}

interface ToolbarState {
  formats: Record<'bold' | 'italic' | 'strikethrough' | 'code', boolean>;
  isLink: boolean;
  block: Block;
}

const INITIAL: ToolbarState = {
  formats: {bold: false, italic: false, strikethrough: false, code: false},
  isLink: false,
  block: 'paragraph'
};

function $blockOf(node: LexicalNode): Block {
  const list = $findMatchingParent(node, $isListNode);
  if (list && $isListNode(list)) return list.getListType() === 'number' ? 'number' : 'bullet';
  if ($findMatchingParent(node, $isQuoteNode)) return 'quote';
  if ($findMatchingParent(node, $isCodeNode)) return 'code';
  const heading = $findMatchingParent(node, $isHeadingNode);
  if (heading && $isHeadingNode(heading)) {
    const tag = heading.getTag();
    return isHeadingTag(tag) ? tag : 'h3';
  }
  const top = node.getTopLevelElement();
  return top === null || top.getType() === 'paragraph' ? 'paragraph' : 'other';
}

function sameToolbarState(a: ToolbarState, b: ToolbarState): boolean {
  return (
    a.isLink === b.isLink &&
    a.block === b.block &&
    a.formats.bold === b.formats.bold &&
    a.formats.italic === b.formats.italic &&
    a.formats.strikethrough === b.formats.strikethrough &&
    a.formats.code === b.formats.code
  );
}

function $readToolbarState(): ToolbarState {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return INITIAL;
  const anchor = selection.anchor.getNode();
  return {
    formats: {
      bold: selection.hasFormat('bold'),
      italic: selection.hasFormat('italic'),
      strikethrough: selection.hasFormat('strikethrough'),
      code: selection.hasFormat('code')
    },
    isLink: $findMatchingParent(anchor, $isLinkNode) !== null,
    block: $blockOf(anchor)
  };
}


/**
 * Formatting for keyboard and pointer alike, next to the Markdown shortcuts (typing `**bold**`,
 * `- ` and so on works too). Arrow keys move between the buttons; Tab leaves the toolbar. After a
 * change, focus goes back to the text.
 */
export function Toolbar() {
  const [editor] = useLexicalComposerContext();
  const [state, setState] = useState<ToolbarState>(INITIAL);

  useEffect(() => {
    // Most updates (typing) change nothing the toolbar shows: those don't re-render it.
    const show = (next: ToolbarState) =>
      setState(previous => (sameToolbarState(previous, next) ? previous : next));
    const refresh = () => editor.read(() => show($readToolbarState()));
    return mergeRegister(
      editor.registerUpdateListener(({editorState}) =>
        editorState.read(() => show($readToolbarState()))
      ),
      editor.registerCommand(
        SELECTION_CHANGE_COMMAND,
        () => {
          refresh();
          return false;
        },
        COMMAND_PRIORITY_LOW
      )
    );
  }, [editor]);

  const format = (type: TextFormatType) => {
    editor.dispatchCommand(FORMAT_TEXT_COMMAND, type);
    refocus(editor);
  };

  const setBlock = (block: Block) => {
    const isActive = state.block === block;
    if (block === 'bullet' || block === 'number') {
      editor.dispatchCommand(
        isActive
          ? REMOVE_LIST_COMMAND
          : block === 'bullet'
            ? INSERT_UNORDERED_LIST_COMMAND
            : INSERT_ORDERED_LIST_COMMAND,
        undefined
      );
    } else {
      editor.update(() => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection)) return;
        $setBlocksType(selection, () =>
          isActive
            ? $createParagraphNode()
            : block === 'quote'
              ? $createQuoteNode()
              : $createCodeNode()
        );
      });
    }
    refocus(editor);
  };

  const setTextStyle = (key: Key | null) => {
    if (key !== 'paragraph' && !isHeadingTag(key)) return;
    editor.update(() => {
      const selection = $getSelection();
      if (!$isRangeSelection(selection)) return;
      $setBlocksType(selection, () =>
        key === 'paragraph' ? $createParagraphNode() : $createHeadingNode(key)
      );
    });
    // The picker's popover gives focus back to its button as it closes: back to the text after.
    requestAnimationFrame(() => refocus(editor));
  };

  // The picker names the current style; lists, quotes and code blocks aren't one of them.
  const textStyle = state.block === 'paragraph' || isHeadingTag(state.block) ? state.block : null;

  return (
    <AriaToolbar aria-label="Formatting" className={toolbar}>
      <Picker
        aria-label="Text style"
        placeholder="Text style"
        size="S"
        isQuiet
        items={TEXT_STYLES}
        selectedKey={textStyle}
        onSelectionChange={setTextStyle}
        styles={style({width: 128, flexShrink: 0})}>
        {item => <PickerItem id={item.id}>{item.name}</PickerItem>}
      </Picker>
      <span className={style({display: 'flex', height: 20, marginX: 4})}>
        <Divider orientation="vertical" size="S" />
      </span>
      <FormatButton
        label="Bold"
        keys={shortcut('B')}
        isSelected={state.formats.bold}
        onChange={() => format('bold')}>
        <TextBoldIcon />
      </FormatButton>
      <FormatButton
        label="Italic"
        keys={shortcut('I')}
        isSelected={state.formats.italic}
        onChange={() => format('italic')}>
        <TextItalicIcon />
      </FormatButton>
      <FormatButton
        label="Strikethrough"
        isSelected={state.formats.strikethrough}
        onChange={() => format('strikethrough')}>
        <TextStrikeThroughIcon />
      </FormatButton>
      <FormatButton
        label="Inline code"
        isSelected={state.formats.code}
        onChange={() => format('code')}>
        <CodeIcon />
      </FormatButton>
      <LinkControl isLink={state.isLink} />
      <span className={style({display: 'flex', height: 20, marginX: 4})}>
        <Divider orientation="vertical" size="S" />
      </span>
      <FormatButton
        label="Bulleted list"
        isSelected={state.block === 'bullet'}
        onChange={() => setBlock('bullet')}>
        <ListBulletedIcon />
      </FormatButton>
      <FormatButton
        label="Numbered list"
        isSelected={state.block === 'number'}
        onChange={() => setBlock('number')}>
        <ListNumberedIcon />
      </FormatButton>
      <FormatButton
        label="Quote"
        isSelected={state.block === 'quote'}
        onChange={() => setBlock('quote')}>
        <QuoteIcon />
      </FormatButton>
      <FormatButton
        label="Code block"
        isSelected={state.block === 'code'}
        onChange={() => setBlock('code')}>
        <CodeBlockIcon />
      </FormatButton>
      <InsertImageButton />
    </AriaToolbar>
  );
}

function FormatButton({
  label,
  keys,
  isSelected,
  onChange,
  children
}: {
  label: string;
  keys?: string;
  isSelected: boolean;
  onChange: () => void;
  children: ReactNode;
}) {
  return (
    <TooltipTrigger>
      <ToggleButton isQuiet size="S" aria-label={label} isSelected={isSelected} onChange={onChange}>
        {children}
      </ToggleButton>
      <Tooltip>{keys ? `${label} (${keys})` : label}</Tooltip>
    </TooltipTrigger>
  );
}

/**
 * Adds a link to the selected text (or inserts the address as a link), or changes or removes
 * the link the caret is in. The selection is kept while focus is in the popover. The popover
 * doesn't hold on to focus, so that it can go back to the text afterwards (and leaving it closes
 * it); Escape returns to the button.
 */
function LinkControl({isLink}: {isLink: boolean}) {
  const [editor] = useLexicalComposerContext();
  const [isOpen, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [saved, setSaved] = useState<BaseSelection | null>(null);
  const [error, setError] = useState<string | null>(null);

  const open = useCallback(
    (next: boolean) => {
      if (next) {
        editor.read(() => {
          const selection = $getSelection();
          setSaved(selection ? selection.clone() : null);
          const link = $isRangeSelection(selection)
            ? $findMatchingParent(selection.anchor.getNode(), $isLinkNode)
            : null;
          setUrl($isLinkNode(link) ? link.getURL() : '');
        });
        setError(null);
      }
      setOpen(next);
    },
    [editor]
  );

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const address = url.trim();
    if (!isAllowedUrl(address)) {
      setError(
        'Enter a full address that begins with “https:” or “http:”, or an email address that ' +
          'begins with “mailto:”.'
      );
      return;
    }
    editor.update(() => {
      if (saved) $setSelection(saved.clone());
      const selection = $getSelection();
      if ($isRangeSelection(selection) && selection.isCollapsed() && !isLink) {
        $insertNodes([$createLinkNode(address).append($createTextNode(address))]);
      } else {
        editor.dispatchCommand(TOGGLE_LINK_COMMAND, address);
      }
    });
    setOpen(false);
    refocus(editor);
  }

  function remove() {
    editor.update(() => {
      if (saved) $setSelection(saved.clone());
    });
    editor.dispatchCommand(TOGGLE_LINK_COMMAND, null);
    setOpen(false);
    refocus(editor);
  }

  return (
    <DialogTrigger isOpen={isOpen} onOpenChange={open}>
      <TooltipTrigger>
        <ActionButton isQuiet size="S" aria-label={isLink ? 'Edit link' : 'Add link'}>
          <LinkIcon />
        </ActionButton>
        <Tooltip>{isLink ? 'Edit link' : 'Add link'}</Tooltip>
      </TooltipTrigger>
      <Popover hideArrow isNonModal placement="bottom start" styles={style({width: 320})}>
        {/* A non-modal popover isn't a dialog by itself. (React Aria's Dialog would hold on
            to focus.) */}
        <div role="dialog" aria-label={isLink ? 'Edit link' : 'Add link'}>
          {/* The address is checked here, with Beacon's wording, rather than by the browser. */}
          <Form
            onSubmit={apply}
            validationBehavior="aria"
            validationErrors={error ? {url: error} : {}}>
            <TextField
              label="Link address"
              name="url"
              type="url"
              autoFocus
              value={url}
              onChange={value => {
                setUrl(value);
                setError(null);
              }}
            />
            <ButtonGroup>
              {isLink && (
                <Button variant="secondary" onPress={remove}>
                  Remove link
                </Button>
              )}
              <Button variant="accent" type="submit">
                {isLink ? 'Update' : 'Add'}
              </Button>
            </ButtonGroup>
          </Form>
        </div>
      </Popover>
    </DialogTrigger>
  );
}
