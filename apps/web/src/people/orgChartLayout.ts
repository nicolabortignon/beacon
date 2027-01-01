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
 *   cards wide.
 * - **list:** an indented tree, as narrow as its deepest level.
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

/** A person's card. */
export const CARD_WIDTH = 240;
export const CARD_HEIGHT = 96;
/** "Show more", loading and error rows. */
export const ROW_HEIGHT = 44;
/** Around the whole chart, so focus rings at its edges aren't cut off. */
export const PADDING = 8;
/** How far a stacked column sits to the right of the line that feeds it. */
export const INDENT = 40;
/** Where the line feeding a stacked column runs, from the column's left edge. */
const TRUNK = 20;
/** Between a manager and their reports set side by side (the connecting bus runs halfway). */
const LEVEL_GAP = 40;
/** Between rows in a column, and between a manager and the column under them. */
const STACK_GAP = 12;
/** Between columns side by side. */
const COLUMN_GAP = 24;

function heightOf(node: ChartNode): number {
  return node.kind === 'person' ? CARD_HEIGHT : ROW_HEIGHT;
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

/** Rows one under another, INDENT px in from `x`, where the line that feeds them runs. */
function column(nodes: ChartNode[], measure: (node: ChartNode) => Block): Block {
  const blocks = nodes.map(measure);
  const height =
    blocks.reduce((sum, block) => sum + block.height, 0) + STACK_GAP * (nodes.length - 1);
  return {
    width: INDENT + Math.max(...blocks.map(block => block.width)),
    height,
    cardX: INDENT,
    place(x, y, out) {
      let top = y;
      for (const block of blocks) {
        block.place(x + INDENT, top, out);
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
function measureList(node: ChartNode): Block {
  const height = heightOf(node);
  const children = childrenOf(node);
  if (children.length === 0) return leaf(node);
  const stack = column(children, measureList);
  return {
    width: Math.max(CARD_WIDTH, stack.width),
    height: height + STACK_GAP + stack.height,
    cardX: 0,
    place(x, y, out) {
      out.boxes.set(node.key, {x, y, width: CARD_WIDTH, height});
      stack.place(x, y + height + STACK_GAP, out);
      out.connectors.push(elbows(x + TRUNK, y + height, boxesOf(children, out)));
    }
  };
}

function leaf(node: ChartNode): Block {
  const height = heightOf(node);
  return {
    width: CARD_WIDTH,
    height,
    cardX: 0,
    place(x, y, out) {
      out.boxes.set(node.key, {x, y, width: CARD_WIDTH, height});
    }
  };
}

/** Columns for a level in the chart layout: each open branch alone, closed runs stacked. */
function chartColumns(nodes: ChartNode[]): {blocks: Block[]; stacked: (ChartNode[] | null)[]} {
  const blocks: Block[] = [];
  const stacked: (ChartNode[] | null)[] = [];
  let run: ChartNode[] = [];
  const endRun = () => {
    if (run.length === 0) return;
    blocks.push(column(run, leaf));
    stacked.push(run);
    run = [];
  };
  for (const node of nodes) {
    if (isClosed(node)) {
      run.push(node);
    } else {
      endRun();
      blocks.push(measureChart(node));
      stacked.push(null);
    }
  }
  endRun();
  return {blocks, stacked};
}

/** The chart layout of a row and its open branch. */
function measureChart(node: ChartNode): Block {
  const height = heightOf(node);
  const children = childrenOf(node);
  if (children.length === 0) return leaf(node);

  // Only closed reports: one column, straight under the manager.
  if (children.every(isClosed)) {
    const stack = column(children, leaf);
    return {
      width: Math.max(CARD_WIDTH, stack.width),
      height: height + STACK_GAP + stack.height,
      cardX: 0,
      place(x, y, out) {
        out.boxes.set(node.key, {x, y, width: CARD_WIDTH, height});
        stack.place(x, y + height + STACK_GAP, out);
        out.connectors.push(elbows(x + TRUNK, y + height, boxesOf(children, out)));
      }
    };
  }

  // Columns side by side, joined to the manager by a bus halfway between them.
  const {blocks, stacked} = chartColumns(children);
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
    stacked[index] ? offset + lefts[index]! + TRUNK : offset + lefts[index]! + block.cardX + CARD_WIDTH / 2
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
          // The column's own line starts at the bus; stacked rows start INDENT in.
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
export function layoutChart(nodes: ChartNode[], mode: LayoutMode): ChartLayout {
  const out: ChartLayout = {boxes: new Map(), connectors: [], width: 0, height: 0};
  if (nodes.length === 0) return {...out, width: 2 * PADDING, height: 2 * PADDING};

  let width: number;
  let height: number;
  if (mode === 'list') {
    const blocks = nodes.map(measureList);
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
    const {blocks, stacked} = chartColumns(nodes);
    let left = PADDING;
    for (const [index, block] of blocks.entries()) {
      const shift = stacked[index] ? -INDENT : 0;
      block.place(left + shift, PADDING, out);
      left += block.width + shift + COLUMN_GAP;
    }
    width = left - COLUMN_GAP - PADDING;
    height = Math.max(...blocks.map(block => block.height));
  }
  return {...out, width: width + 2 * PADDING, height: height + 2 * PADDING};
}
