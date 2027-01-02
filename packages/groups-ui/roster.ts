import type { InviteEmailStatus } from './invite-share';

/** The created circle and its recipient-bound invitations. */
export type RosterCreated = {
  group: { id: string; name: string };
  invitations: { email: string; link: string; emailStatus?: InviteEmailStatus }[];
};

/** Roster input is an email list, not a CSV containing student or guardian records. */
export function rosterEmails(value: unknown): string[] {
  if (typeof value !== 'string' || value.length > 30000) {
    throw new Error('Paste a roster of at most 100 email addresses.');
  }

  const emails = value
    .trim()
    .split(/[\s,;]+/)
    .filter(Boolean)
    .map(email => email.toLowerCase());

  if (!emails.length || emails.length > 100) {
    throw new Error('Enter between 1 and 100 email addresses.');
  }

  if (emails.some(email => email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    throw new Error('Every roster entry must be an email address. Use commas or new lines.');
  }

  if (new Set(emails).size !== emails.length) {
    throw new Error('Remove duplicate email addresses before creating the group.');
  }

  return emails;
}
