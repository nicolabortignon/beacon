import {documentTitle} from '@beacon/core';
import {useQuery} from '@tanstack/react-query';
import {setupStatusQuery} from '../lib/session';

/**
 * The document title for a page: "Home · Example Ltd", or "Home · Beacon" before the organisation
 * has a name. React hoists the `<title>` into the document's head. The name comes from
 * `setupStatusQuery`, so a rename on the admin page shows at once.
 */
export function DocumentTitle({page}: {page: string}) {
  const orgName = useQuery(setupStatusQuery).data?.orgName;
  return <title>{documentTitle(page, orgName)}</title>;
}
