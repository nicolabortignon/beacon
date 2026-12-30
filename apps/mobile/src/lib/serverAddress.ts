// How a stored server origin is shown to people. Pure, so it can be unit-tested in Node.

/**
 * The address to put back in the connect field. `https://` is hidden because it's what an
 * address without a scheme becomes; `http://` must stay, or resubmitting the field would switch
 * a local server such as http://192.168.1.103:8100 to https.
 */
export function addressForEditing(url: string): string {
  return url.startsWith('https://') ? url.slice('https://'.length) : url;
}

/** "beacon.example.com" or "192.168.1.103:8100", for display only. */
export function displayHost(url: string): string {
  return url.replace(/^https?:\/\//, '');
}
