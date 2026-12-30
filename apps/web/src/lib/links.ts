/** The address of a person's profile. */
export type PersonHref = `/people/${string}`;

export function personHref(id: string): PersonHref {
  return `/people/${encodeURIComponent(id)}`;
}
