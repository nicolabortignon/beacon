import {
  Cell,
  Column,
  Content,
  Heading,
  IllustratedMessage,
  Row,
  TableBody,
  TableHeader,
  TableView
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {hasEmptyTableHeight} from '../test/tables';
import {emptyTable, tableHeight} from './table';

/** The style macro's class names for a style, without the ones every style shares. */
const classesOf = (styles: string) =>
  styles.split(' ').filter(name => name !== '' && !name.startsWith('-macro-static-'));

function Table({rows}: {rows: string[]}) {
  return (
    <TableView aria-label="Things" styles={tableHeight(rows.length)}>
      <TableHeader>
        <Column isRowHeader>Name</Column>
      </TableHeader>
      <TableBody
        items={rows.map(name => ({id: name, name}))}
        renderEmptyState={() => (
          <IllustratedMessage>
            <Heading>Nothing here</Heading>
            <Content>Things appear here.</Content>
          </IllustratedMessage>
        )}>
        {item => (
          <Row id={item.id}>
            <Cell>{item.name}</Cell>
          </Row>
        )}
      </TableBody>
    </TableView>
  );
}

describe('tableHeight', () => {
  it('gives a table without rows a height of its own, so its empty state shows', () => {
    render(<Table rows={[]} />);

    expect(screen.getByRole('heading', {name: 'Nothing here'})).toBeDefined();
    expect(hasEmptyTableHeight(screen.getByRole('grid', {name: 'Things'}))).toBe(true);
  });

  it('leaves a table with rows as tall as its rows', () => {
    render(<Table rows={['One']} />);

    expect(hasEmptyTableHeight(screen.getByRole('grid', {name: 'Things'}))).toBe(false);
  });

  it('is a real height: neither none nor the grid’s own, which collapses to its border', () => {
    const classes = classesOf(emptyTable);

    expect(classes.length).toBeGreaterThan(0);
    expect(classes).not.toEqual(classesOf(style({height: 0})));
    expect(classes).not.toEqual(classesOf(style({height: 'auto'})));
  });
});
