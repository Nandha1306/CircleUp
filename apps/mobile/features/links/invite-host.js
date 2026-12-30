/** Shared plain JavaScript also loads in Expo's Node-based app.config loader. */
export function invitationHost(value) {
  if (!value || value.length > 253 || value !== value.trim()) return undefined;
  const host = value.toLowerCase();
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host)
    ? host : undefined;
}
