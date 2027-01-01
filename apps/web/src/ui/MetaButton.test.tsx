import {screen} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {renderComponent} from '../test/renderComponent';
import {MetaButton} from './MetaButton';

describe('MetaButton', () => {
  it('is a button named by its text, or by its label when it has one', () => {
    renderComponent(
      <>
        <MetaButton>4 comments</MetaButton>
        <MetaButton aria-label="2 votes for Tea">2 votes</MetaButton>
      </>
    );

    expect(screen.getByRole('button', {name: '4 comments'}).tagName).toBe('BUTTON');
    expect(screen.getByRole('button', {name: '2 votes for Tea'}).textContent).toBe('2 votes');
  });

  it('calls onPress when it’s pressed', async () => {
    const onPress = vi.fn();
    const {user} = renderComponent(<MetaButton onPress={onPress}>Seen by 3</MetaButton>);

    await user.click(screen.getByRole('button', {name: 'Seen by 3'}));

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('is reached with Tab and pressed with Enter or Space', async () => {
    const onPress = vi.fn();
    const {user} = renderComponent(<MetaButton onPress={onPress}>Seen by 3</MetaButton>);

    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Seen by 3'}));
    await user.keyboard('{Enter}');
    await user.keyboard(' ');

    expect(onPress).toHaveBeenCalledTimes(2);
  });
});
