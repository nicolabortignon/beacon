import {Card, Content, Heading, IllustratedMessage, Text} from '@react-spectrum/s2';
// The style macro's `style()`, called as a plain function, names the classes a macro call makes.
import {style} from '@react-spectrum/s2/style';
import {render, screen, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {CardGrid, cardByKey} from './CardGrid';

interface Item {
  id: string;
  name: string;
}

const ITEMS: Item[] = [
  {id: 'a', name: 'Design'},
  {id: 'b', name: 'Engines'},
  {id: 'c', name: 'Finance'}
];

function grid(items: Item[], isLoading = false) {
  return render(
    <CardGrid
      aria-label="Groups"
      items={items}
      isLoading={isLoading}
      placeholder={
        <Card>
          <Content>
            <Text slot="title">A group’s name</Text>
          </Content>
        </Card>
      }
      emptyState={
        <IllustratedMessage>
          <Heading>No groups yet</Heading>
        </IllustratedMessage>
      }>
      {item => (
        <Card href={`/groups/${item.id}`}>
          <Content>
            <Text slot="title">{item.name}</Text>
          </Content>
        </Card>
      )}
    </CardGrid>
  );
}

/** Whether `element` has every class `styles` sets (less the marker each style() call adds). */
function hasStyle(element: Element | null, styles: string): boolean {
  const own = new Set(element?.getAttribute('class')?.split(' '));
  return styles
    .split(' ')
    .filter(name => name !== '' && !name.startsWith('-macro-static-'))
    .every(name => own.has(name));
}

describe('CardGrid', () => {
  it('lists every card at once, each an S2 card link filling its cell', () => {
    grid(ITEMS);

    const list = screen.getByRole('list', {name: 'Groups'});
    expect(list.getAttribute('aria-busy')).toBeNull();
    const links = within(list).getAllByRole('link');
    expect(links.map(link => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Design', '/groups/a'],
      ['Engines', '/groups/b'],
      ['Finance', '/groups/c']
    ]);
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    // As wide as its column, not S2's standalone 320px.
    expect(hasStyle(links[0]!, style({width: 'full'}))).toBe(true);
  });

  it('finds a card by its key, for "Show more" to move focus to', () => {
    const {container} = grid(ITEMS);

    expect(cardByKey(container, 'b')).toBe(screen.getByRole('link', {name: 'Engines'}));
    expect(cardByKey(container, 'z')).toBeUndefined();
  });

  it('shows placeholders, hidden from screen readers, while the first page loads', () => {
    grid([], true);

    const list = screen.getByRole('list', {name: 'Groups'});
    expect(list.getAttribute('aria-busy')).toBe('true');
    expect(within(list).queryAllByRole('listitem')).toHaveLength(0);
    expect(list.querySelectorAll('li[aria-hidden="true"]').length).toBeGreaterThan(0);
    expect(screen.queryByRole('heading', {name: 'No groups yet'})).toBeNull();
  });

  it('shows the empty state instead of the list once there is nothing to show', () => {
    grid([]);

    expect(screen.getByRole('heading', {name: 'No groups yet'})).toBeDefined();
    expect(screen.queryByRole('list')).toBeNull();
  });
});
