import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useQuery} from '@tanstack/react-query';
import {PageLayout} from '../app/PageLayout';
import {setupStatusQuery} from '../lib/session';
import {LogoSection} from '../organisation-admin/LogoSection';
import {NameForm} from '../organisation-admin/NameForm';

const heading = style({font: 'title-lg', color: 'heading', margin: 0});
const section = style({display: 'flex', flexDirection: 'column', gap: 16});

/**
 * Admin › Organisation (Fomalhaut part 3): the organisation's name and logo, as the header and
 * the sign-in screen show them. Both come from `GET /setup`, which every change updates in place.
 */
export function AdminOrganisationPage() {
  const status = useQuery(setupStatusQuery).data;
  return (
    <PageLayout
      title="Organisation"
      description="How your organisation appears in Beacon: its name and logo, in the header and on the sign-in screen."
      width="form">
      {status && (
        <>
          <section className={section} aria-labelledby="organisation-name">
            <h2 id="organisation-name" className={heading}>
              Name
            </h2>
            <NameForm name={status.orgName ?? ''} />
          </section>
          <LogoSection logo={status.orgLogo} />
        </>
      )}
    </PageLayout>
  );
}
