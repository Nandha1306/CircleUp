/** The part of a group member needed to show a name. */
export interface NamedMember {
  userId: string;
  role: string;
  displayName?: string;
}

/** Compare names the way people read them: letter case and outer spaces do not matter. */
const readable = (name?: string) => name?.trim().toLowerCase();

/** Name a person from the member list without ever showing a raw user id. */
export function memberName(members: NamedMember[], userId: string): string {
  const index = members.findIndex(member => member.userId === userId);
  const member = members[index];

  if (!member) return 'Member';

  // Groups repeats the id as the name when Identity could not be asked.
  const name = member.displayName;

  if (!name || name === userId) return member.role === 'owner' ? 'Circle owner' : `Member ${index + 1}`;

  // Names must stay different when choosing whom to pay, and "You" is the reader's own label.
  const shared =
    readable(name) === 'you' ||
    members.some(other => other.userId !== userId && readable(other.displayName) === readable(name));

  return shared ? `${name} (${userId.slice(0, 4)})` : name;
}
