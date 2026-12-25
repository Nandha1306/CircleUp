import { IdentityError } from './errors.js';

/** Turn an email into the one form used to store and compare accounts. */
export function emailKey(email: string): string {
  const trimmed = email.trim();

  if (!trimmed || trimmed.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    throw new IdentityError(400, 'INVALID_EMAIL', 'Provide a valid email');
  }

  const at = trimmed.lastIndexOf('@');

  return trimmed.slice(0, at) + trimmed.slice(at).toLowerCase();
}
