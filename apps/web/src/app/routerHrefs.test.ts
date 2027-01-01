import type {LinkProps} from 'react-aria-components';
import {describe, expectTypeOf, it} from 'vitest';

type Href = NonNullable<LinkProps['href']>;

// Checked by the typechecker: links to these addresses stay inside the app (RouterConfig in
// AppShell.tsx) without a cast.
describe('in-app link addresses', () => {
  it('include announcement reports and People with search parameters, such as the org chart', () => {
    expectTypeOf<'/announcements/a1'>().toExtend<Href>();
    expectTypeOf<'/people?tab=org-chart&focus=u1'>().toExtend<Href>();
  });

  it('still refuse addresses the app has no page for', () => {
    expectTypeOf<'/nowhere/a1'>().not.toExtend<Href>();
  });
});
