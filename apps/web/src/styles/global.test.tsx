import {ActionButton, Provider, TextField, Tooltip, TooltipTrigger} from '@react-spectrum/s2';
import {render} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import globalCss from './global.css?raw';

// global.css sets field help text in Geist Mono by targeting these slot attributes. If S2 stopped
// rendering them, that rule would silently stop applying.
describe('slot attributes that global.css targets', () => {
  it('are rendered on S2 field descriptions and error messages', () => {
    const {container} = render(
      <Provider>
        <TextField label="Email" description="Use your work email address" />
        <TextField label="Name" isInvalid errorMessage="Enter your name" />
      </Provider>
    );

    expect(container.querySelector('[slot="description"]')?.textContent).toBe(
      'Use your work email address'
    );
    expect(container.querySelector('[slot="errorMessage"]')?.textContent).toBe('Enter your name');
  });
});

// global.css sets S2 tooltips (12px text) in Geist Mono by targeting their ARIA role.
describe('the role that global.css targets on tooltips', () => {
  it('is rendered on S2 tooltips', () => {
    render(
      <Provider>
        <TooltipTrigger isOpen>
          <ActionButton>Like</ActionButton>
          <Tooltip>Like this post</Tooltip>
        </TooltipTrigger>
      </Provider>
    );

    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Like this post');
  });
});

// S2 sets no font on the page or on its Provider: each component sets its own. Text in a plain
// element whose style has no `font` once fell back to the browser's default serif (the reporters on
// a report's page). The page's own font is the text face, so such text inherits Switzer, or the
// system sans without it.
describe('the page font that global.css sets', () => {
  it('is the text face, through S2’s own hook', () => {
    const body = /(?:^|\n)body\s*\{([^}]*)\}/.exec(globalCss)?.[1];
    expect(body).toBeDefined();
    expect(body).toMatch(/font-family:\s*var\(--s2-font-family-sans\);/);
  });
});
