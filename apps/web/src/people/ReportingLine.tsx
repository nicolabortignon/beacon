import {managersFromChain, type UserProfile, type UserSummary} from '@beacon/core';
import {Breadcrumb, Breadcrumbs, Button, Content, Heading, InlineAlert} from '@react-spectrum/s2';
import {useQuery} from '@tanstack/react-query';
import {errorMessage} from '../lib/errors';
import {problemOf} from '../lib/http';
import {personHref} from '../lib/links';
import {breadcrumbsBox} from '../ui/breadcrumbs';
import {orgChartChainQuery} from './orgChartApi';

type Person = Pick<UserSummary, 'id' | 'displayName'>;

/**
 * The people on a profile's reporting line, top first, ending with the person: their managers from
 * the chain once it's here, otherwise their direct manager alone. Empty without a manager.
 */
export function reportingTrail(person: UserProfile, chain: readonly Person[] | undefined): Person[] {
  if (person.manager === null) return [];
  const managers = chain ? managersFromChain(chain, person.id) : null;
  return [...(managers?.length ? managers : [person.manager]), person];
}

/**
 * Who a person reports to, from the top of the organisation down to them, as S2 breadcrumbs: each
 * manager links to their profile, and the person is the current item. The direct manager, which
 * the profile carries, shows at once; the rest of the chain (Markab's `GET /org-chart/{id}/chain`)
 * fills in when it arrives. Breadcrumbs show at most four items, folding the ones in between into
 * their menu as space requires.
 */
export function ReportingLine({person}: {person: UserProfile}) {
  const chain = useQuery({
    ...orgChartChainQuery(person.id),
    enabled: person.manager !== null && person.status === 'active'
  });
  const trail = reportingTrail(person, chain.data?.people);
  if (trail.length === 0) return null;
  // A 404 means they left meanwhile: the direct manager is all there is to show.
  const failed = chain.isError && problemOf(chain.error)?.status !== 404;
  return (
    <>
      {/* Drawn again when the chain arrives: managers added in front of the ones shown would
          otherwise be put after them. The box keeps them from widening the page. */}
      <div className={breadcrumbsBox}>
        <Breadcrumbs key={trail.length} aria-label="Reporting line, from the top">
          {trail.map(({id, displayName}, index) => (
            <Breadcrumb
              key={id}
              id={id}
              href={index < trail.length - 1 ? personHref(id) : undefined}>
              {displayName}
            </Breadcrumb>
          ))}
        </Breadcrumbs>
      </div>
      {failed && (
        <InlineAlert variant="negative">
          <Heading>The rest of the reporting line couldn’t be loaded</Heading>
          <Content>
            {errorMessage(chain.error)}{' '}
            <Button
              variant="secondary"
              size="S"
              isPending={chain.isFetching}
              onPress={() => void chain.refetch()}>
              Try again
            </Button>
          </Content>
        </InlineAlert>
      )}
    </>
  );
}
