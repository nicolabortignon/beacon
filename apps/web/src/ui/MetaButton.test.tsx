// The style macro's `css()`, called as a plain function, names the class a macro call would make.
import {css} from '@react-spectrum/s2/style';
import {screen} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {renderComponent} from '../test/renderComponent';
import {hitArea} from './hitArea';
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

  it('can be pressed over at least 24px square, and 44px on touch screens', () => {
    renderComponent(<MetaButton>Seen by 3</MetaButton>);

    // hitArea()'s defaults are those minimums (hitArea.test.ts).
    const classes = screen.getByRole('button', {name: 'Seen by 3'}).className.split(' ');
    expect(classes).toContain(css(hitArea(24, 44)));
  });
});
