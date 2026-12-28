/** Normalized destination chosen by the owner when creating an invitation. */
export type InviteTarget =
  | { channel: 'link' }
  | { channel: 'email'; email: string }
  | { channel: 'phone'; phone: string };

/** What Groups decided about the email for one invitation. */
export type InviteEmailStatus = 'queued' | 'limit_reached' | 'off';

/** Tell the owner about the email, promising one only when Groups accepted it. */
export function inviteEmailNote(email: string, status?: InviteEmailStatus): string {
  if (status === 'queued') return `An email will be sent to ${email}.`;

  if (status === 'limit_reached') {
    return `No email will be sent to ${email}: the daily email limit is reached. The link still works.`;
  }

  return `No email is sent to ${email}.`;
}

/** Parse the owner's input into a link, email address, or E.164 phone number. */
export function inviteTarget(value: string): InviteTarget {
  const trimmed = value.trim();

  if (!trimmed) return { channel: 'link' };
  if (trimmed.includes('@')) return { channel: 'email', email: trimmed };

  const phone = trimmed.replace(/[\s().-]/g, '');

  if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
    throw new Error(
      'Enter an email address, or a phone number with its country code, for example +91 98765 43210.',
    );
  }

  return { channel: 'phone', phone };
}

/** Build buttons that open the owner's own email, SMS or WhatsApp app with a ready message. */
export function inviteShares(
  target: InviteTarget,
  link: string,
  groupName: string,
): { label: string; url: string }[] {
  if (target.channel === 'link') return [];

  // When no web origin is known, the link is only a path that must be pasted into the app.
  const hint = /^https?:\/\//i.test(link)
    ? ''
    : ' Open CircleUp and paste this into "Invitation link or token".';

  const message =
    `Join my circle "${groupName}" on CircleUp: ${link}\nThis invitation lasts 24 hours.` + hint;

  if (target.channel === 'email') {
    // Keep '@' readable in mailto addresses while encoding every other special character.
    const recipient = encodeURIComponent(target.email).replace(/%40/g, '@');
    const subject = encodeURIComponent(`Join "${groupName}" on CircleUp`);

    return [
      {
        label: 'Open email app',
        url: `mailto:${recipient}?subject=${subject}&body=${encodeURIComponent(message)}`,
      },
    ];
  }

  return [
    {
      label: 'Open SMS app',
      url: `sms:${target.phone}?body=${encodeURIComponent(message)}`,
    },
    {
      label: 'Open WhatsApp',
      url: `https://wa.me/${target.phone.slice(1)}?text=${encodeURIComponent(message)}`,
    },
  ];
}
