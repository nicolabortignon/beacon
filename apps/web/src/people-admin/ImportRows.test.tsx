import {render, screen, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {hasEmptyTableHeight} from '../test/tables';
import {ImportRows} from './ImportRows';

describe('ImportRows', () => {
  it('says when there are no rows to show, in a table tall enough to show it', () => {
    render(<ImportRows rows={[]} label="Rows of people.csv" />);

    const table = screen.getByRole('grid', {name: 'Rows of people.csv'});
    expect(within(table).getByRole('heading', {name: 'No rows to show'})).toBeDefined();
    expect(hasEmptyTableHeight(table)).toBe(true);
  });
});
