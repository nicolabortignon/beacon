import {Provider, TextField} from '@react-spectrum/s2';
import {render} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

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
