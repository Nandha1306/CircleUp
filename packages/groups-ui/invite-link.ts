/** Return a complete invitation URL when a web origin is known, otherwise keep the path. */
export function inviteLink(link: string, webOrigin?: string): string {
  if (!webOrigin) return link;

  return new URL(link, webOrigin).href;
}
