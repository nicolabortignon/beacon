import type {ChartNode} from './orgChartTree';

/**
 * Where each row of the org chart goes, and the lines between managers and their reports. Pure,
 * so it can be tested without a browser. Units are CSS pixels at S2's medium scale; the chart
 * multiplies them by `--s2-scale`, so touch screens get S2's larger sizes.
 *
 * Two layouts, both keeping reading order (the tree's DOM order: a manager, then their open
 * branch, then the next colleague) running left to right and top to bottom:
 * - **chart:** managers above their reports. Open branches sit side by side; runs of colleagues
 *   without an open branch stack in a column, so a level of twenty doesn't make the chart twenty
 *   cards wide. It's as wide as it needs, and scrolls sideways in its own area.
 * - **list:** an indented tree, as narrow as its deepest level. Given the width it has, its cards
 *   narrow to fit (down to `MIN_CARD_WIDTH`), and deep trees take a smaller indent step, so it
 *   doesn't scroll sideways on a phone.
 *
 * Rows are as tall as their text needs (it wraps, and grows with text-only zoom and text spacing),
 * so the chart measures them once drawn and lays them out again; until then, rows get their
 * minimum heights.
 */

export type LayoutMode = 'chart' | 'list';

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ChartLayout {
  /** Each row's box, by row key. */
  boxes: Map<string, Box>;
  /** SVG path data for the connecting lines, one path per manager with an open branch. */
  connectors: string[];
  width: number;
  height: number;
}

/** A person's card: its width, and its minimum height. */
export const CARD_WIDTH = 240;
export const CARD_HEIGHT = 96;
/** The narrowest a card gets in the list layout, where it narrows to fit the screen. */
export const MIN_CARD_WIDTH = 128;
/**
 * Cards narrower than this leave out the initials, so the name and job get the room, and take
 * them back once wider than `AVATAR_SHOW_ABOVE`. The gap between is wider than a scrollbar: when
 * leaving them out makes the page short enough to lose its scrollbar, the cards widen by that
 * much without taking them back, so they don't flip back and forth. See `initialsShown`.
 */
export const AVATAR_HIDE_BELOW = 196;
export const AVATAR_SHOW_ABOVE = 216;
/** The minimum height of "Show more", loading and error rows. */
export const ROW_HEIGHT = 44;
/** Around the whole chart, so focus rings at its edges aren't cut off. */
export const PADDING = 8;
/** How far a stacked column sits to the right of the line that feeds it. */
export const INDENT = 40;
/** The smallest indent step the list layout takes, for deep trees on narrow screens. */
export const MIN_INDENT = 12;
/** Between a manager and their reports set side by side (the connecting bus runs halfway). */
const LEVEL_GAP = 40;
/** Between rows in a column, and between a manager and the column under them. */
const STACK_GAP = 12;
/** Between columns side by side. */
const COLUMN_GAP = 24;

export interface LayoutOptions {
  /**
   * The width the chart has, in layout units (CSS pixels over `--s2-scale`). The list layout
   * fits its cards to it; the chart layout ignores it. Without it, cards are `CARD_WIDTH` wide.
   */
  available?: number;
  /** Rows' measured heights, by key, in layout units. Rows not measured get their minimum. */
  heights?: ReadonlyMap<string, number>;
}

/** What a layout needs to know to place rows. */
interface Sizes {
  heightOf(node: ChartNode): number;
  /** A card's width at a level (1 at the top). */
  widthAt(level: number): number;
  /** How far a stacked column sits to the right of the line that feeds it. */
  indent: number;
  /** Where the line feeding a stacked column runs, from the column's left edge. */
  trunk: number;
}

function minimumHeight(node: ChartNode): number {
  return node.kind === 'person' ? CARD_HEIGHT : ROW_HEIGHT;
}

function deepestLevel(nodes: readonly ChartNode[]): number {
  return Math.max(0, ...nodes.map(node => Math.max(node.level, deepestLevel(childrenOf(node)))));
}

/**
 * Whether a card `width` wide shows the initials, given whether it did before: below
 * `AVATAR_HIDE_BELOW` it doesn't, above `AVATAR_SHOW_ABOVE` it does, and in between it keeps what
 * it had. Without a width (not placed yet), it keeps what it had too.
 */
export function initialsShown(width: number | undefined, wereShown: boolean): boolean {
  if (width === undefined) return wereShown;
  if (width < AVATAR_HIDE_BELOW) return false;
  if (width > AVATAR_SHOW_ABOVE) return true;
  return wereShown;
}

/**
 * The `available` width to lay the list out for: none when `available` already gives every card
 * its full width with the full indent (the layout is the same as without it, so resizing the
 * window there changes nothing), otherwise `available` in whole units, so fractions of a pixel
 * change nothing either.
 */
export function listFitWidth(
  nodes: readonly ChartNode[],
  available: number | undefined
): number | undefined {
  if (available === undefined) return undefined;
  const full = 2 * PADDING + (Math.max(1, deepestLevel(nodes)) - 1) * INDENT + CARD_WIDTH;
  return available >= full ? undefined : Math.floor(available);
}

function sizesFor(nodes: ChartNode[], mode: LayoutMode, options: LayoutOptions): Sizes {
  const {available, heights} = options;
  const heightOf = (node: ChartNode) =>
    Math.max(minimumHeight(node), heights?.get(node.key) ?? 0);
  if (mode === 'chart' || available === undefined) {
    return {heightOf, widthAt: () => CARD_WIDTH, indent: INDENT, trunk: INDENT / 2};
  }
  // One indent step for the whole list, as big as lets its deepest level keep the minimum card
  // width, within bounds; each card then takes the width left at its level, up to the usual.
  const room = available - 2 * PADDING;
  const depth = deepestLevel(nodes);
  const fit = depth > 1 ? Math.floor((room - MIN_CARD_WIDTH) / (depth - 1)) : INDENT;
  const indent = Math.min(INDENT, Math.max(MIN_INDENT, fit));
  return {
    heightOf,
    widthAt: level =>
      Math.min(CARD_WIDTH, Math.max(MIN_CARD_WIDTH, Math.floor(room - (level - 1) * indent))),
    indent,
    trunk: indent / 2
  };
}

function childrenOf(node: ChartNode): ChartNode[] {
  return node.kind === 'person' && node.expanded ? node.children : [];
}

/** Whether a row sits in a stacked column: it has no open branch below it. */
function isClosed(node: ChartNode): boolean {
  return childrenOf(node).length === 0;
}

/** A measured piece of the chart, placed later by its top-left corner. */
interface Block {
  width: number;
  height: number;
  /** Where the block's own card sits, from its left edge (0 when it has none). */
  cardX: number;
  place(x: number, y: number, out: ChartLayout): void;
}

/** Rows one under another, an indent in from `x`, where the line that feeds them runs. */
function column(nodes: ChartNode[], measure: (node: ChartNode) => Block, sizes: Sizes): Block {
  const blocks = nodes.map(measure);
  const height =
    blocks.reduce((sum, block) => sum + block.height, 0) + STACK_GAP * (nodes.length - 1);
  return {
    width: sizes.indent + Math.max(...blocks.map(block => block.width)),
    height,
    cardX: sizes.indent,
    place(x, y, out) {
      let top = y;
      for (const block of blocks) {
        block.place(x + sizes.indent, top, out);
        top += block.height + STACK_GAP;
      }
    }
  };
}

/** Elbows from a vertical line at `trunkX`, starting at `fromY`, to each row's left edge. */
function elbows(trunkX: number, fromY: number, rows: Box[]): string {
  const middles = rows.map(row => row.y + row.height / 2);
  const last = Math.max(...middles);
  return [
    `M${trunkX} ${fromY}V${last}`,
    ...rows.map((row, index) => `M${trunkX} ${middles[index]}H${row.x}`)
  ].join('');
}

function boxesOf(nodes: ChartNode[], out: ChartLayout): Box[] {
  return nodes.map(node => out.boxes.get(node.key)!);
}

/** The list layout of a row and its open branch. */
function measureList(node: ChartNode, sizes: Sizes): Block {
  const height = sizes.heightOf(node);
  const width = sizes.widthAt(node.level);
  const children = childrenOf(node);
  if (children.length === 0) return leaf(node, sizes);
  const stack = column(children, child => measureList(child, sizes), sizes);
  return {
    width: Math.max(width, stack.width),
    height: height + STACK_GAP + stack.height,
    cardX: 0,
    place(x, y, out) {
      out.boxes.set(node.key, {x, y, width, height});
      stack.place(x, y + height + STACK_GAP, out);
      out.connectors.push(elbows(x + sizes.trunk, y + height, boxesOf(children, out)));
    }
  };
}

function leaf(node: ChartNode, sizes: Sizes): Block {
  const height = sizes.heightOf(node);
  const width = sizes.widthAt(node.level);
  return {
    width,
    height,
    cardX: 0,
    place(x, y, out) {
      out.boxes.set(node.key, {x, y, width, height});
    }
  };
}

/** Columns for a level in the chart layout: each open branch alone, closed runs stacked. */
function chartColumns(
  nodes: ChartNode[],
  sizes: Sizes
): {blocks: Block[]; stacked: (ChartNode[] | null)[]} {
  const blocks: Block[] = [];
  const stacked: (ChartNode[] | null)[] = [];
  let run: ChartNode[] = [];
  const endRun = () => {
    if (run.length === 0) return;
    blocks.push(column(run, node => leaf(node, sizes), sizes));
    stacked.push(run);
    run = [];
  };
  for (const node of nodes) {
    if (isClosed(node)) {
      run.push(node);
    } else {
      endRun();
      blocks.push(measureChart(node, sizes));
      stacked.push(null);
    }
  }
  endRun();
  return {blocks, stacked};
}

/** The chart layout of a row and its open branch. */
function measureChart(node: ChartNode, sizes: Sizes): Block {
  const height = sizes.heightOf(node);
  const children = childrenOf(node);
  if (children.length === 0) return leaf(node, sizes);

  // Only closed reports: one column, straight under the manager.
  if (children.every(isClosed)) {
    const stack = column(children, child => leaf(child, sizes), sizes);
    return {
      width: Math.max(CARD_WIDTH, stack.width),
      height: height + STACK_GAP + stack.height,
      cardX: 0,
      place(x, y, out) {
        out.boxes.set(node.key, {x, y, width: CARD_WIDTH, height});
        stack.place(x, y + height + STACK_GAP, out);
        out.connectors.push(elbows(x + sizes.trunk, y + height, boxesOf(children, out)));
      }
    };
  }

  // Columns side by side, joined to the manager by a bus halfway between them.
  const {blocks, stacked} = chartColumns(children, sizes);
  const lefts: number[] = [];
  let right = 0;
  for (const block of blocks) {
    lefts.push(right);
    right += block.width + COLUMN_GAP;
  }
  const columnsWidth = right - COLUMN_GAP;
  const width = Math.max(CARD_WIDTH, columnsWidth);
  const offset = (width - columnsWidth) / 2;
  // Where each column joins the bus: a stacked column's line, or a branch's card centre.
  const joins = blocks.map((block, index) =>
    stacked[index]
      ? offset + lefts[index]! + sizes.trunk
      : offset + lefts[index]! + block.cardX + CARD_WIDTH / 2
  );
  const centre = (joins[0]! + joins.at(-1)!) / 2;
  const cardX = Math.min(Math.max(centre - CARD_WIDTH / 2, 0), width - CARD_WIDTH);
  return {
    width,
    height: height + LEVEL_GAP + Math.max(...blocks.map(block => block.height)),
    cardX,
    place(x, y, out) {
      out.boxes.set(node.key, {x: x + cardX, y, width: CARD_WIDTH, height});
      const top = y + height + LEVEL_GAP;
      const bus = y + height + LEVEL_GAP / 2;
      const parts = [`M${x + cardX + CARD_WIDTH / 2} ${y + height}V${bus}`];
      parts.push(`M${x + joins[0]!} ${bus}H${x + joins.at(-1)!}`);
      for (const [index, block] of blocks.entries()) {
        const left = x + offset + lefts[index]!;
        block.place(left, top, out);
        const run = stacked[index];
        if (run) {
          // The column's own line starts at the bus; stacked rows start an indent in.
          parts.push(elbows(x + joins[index]!, bus, boxesOf(run, out)));
        } else {
          parts.push(`M${x + joins[index]!} ${bus}V${top}`);
        }
      }
      out.connectors.push(parts.join(''));
    }
  };
}

/** Lays out the chart's rows (the top level, with open branches nested in them). */
export function layoutChart(
  nodes: ChartNode[],
  mode: LayoutMode,
  options: LayoutOptions = {}
): ChartLayout {
  const out: ChartLayout = {boxes: new Map(), connectors: [], width: 0, height: 0};
  if (nodes.length === 0) return {...out, width: 2 * PADDING, height: 2 * PADDING};
  const sizes = sizesFor(nodes, mode, options);

  let width: number;
  let height: number;
  if (mode === 'list') {
    const blocks = nodes.map(node => measureList(node, sizes));
    let top = PADDING;
    for (const block of blocks) {
      block.place(PADDING, top, out);
      top += block.height + STACK_GAP;
    }
    width = Math.max(...blocks.map(block => block.width));
    height = top - STACK_GAP - PADDING;
  } else {
    // The top level has no manager to hang from: its columns sit side by side, with no lines,
    // and stacked columns start at their left edge.
    const {blocks, stacked} = chartColumns(nodes, sizes);
    let left = PADDING;
    for (const [index, block] of blocks.entries()) {
      const shift = stacked[index] ? -sizes.indent : 0;
      block.place(left + shift, PADDING, out);
      left += block.width + shift + COLUMN_GAP;
    }
    width = left - COLUMN_GAP - PADDING;
    height = Math.max(...blocks.map(block => block.height));
  }
  return {...out, width: width + 2 * PADDING, height: height + 2 * PADDING};
}
