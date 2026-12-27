/** A member's notification choices, in the shape the API reads and saves. */
export type NotificationPreferences = {
  email: boolean;
  push: boolean;
  mutedGroupIds: string[];
};

/** The part of a circle that the settings screens show. */
export type PreferenceCircle = { id: string; name: string };

/** The three requests the settings need. Web and phone each supply their own signed-in version. */
export interface PreferencesApi {
  read(): Promise<unknown>;
  save(preferences: NotificationPreferences): Promise<unknown>;
  circles(cursor?: string): Promise<{ items: PreferenceCircle[]; nextCursor?: string }>;
}

/** Everything a settings screen needs before it may show a form. */
export type LoadedSettings = {
  preferences: NotificationPreferences;
  circles: PreferenceCircle[];
};

/** Shared words, so both screens describe the same behavior. */
export const settingsText = {
  email: 'Email is used for circle invitations when email delivery is available. ' +
    'Sign-in codes are always sent.',
  push: 'Browser notices reach only the browsers where you turned notifications on.',
  mute: 'Muted circles send no invitation emails or browser notices. ' +
    'Most of their updates also stay out of your inbox.',
};

// A broken cursor must not keep the screen loading forever.
const maxCirclePages = 20;

/** Accept only a complete answer. A missing field must never turn into "off" or "nothing muted". */
export function checkPreferences(value: unknown): NotificationPreferences {
  const answer = value as Partial<NotificationPreferences> | null | undefined;

  if (
    typeof answer?.email !== 'boolean' ||
    typeof answer.push !== 'boolean' ||
    !Array.isArray(answer.mutedGroupIds) ||
    !answer.mutedGroupIds.every(id => typeof id === 'string')
  ) {
    throw new Error('Invalid notification settings response');
  }

  return {
    email: answer.email,
    push: answer.push,
    mutedGroupIds: [...answer.mutedGroupIds],
  };
}

/** Read the saved choices and the member's circles. One failure fails the whole load. */
export async function loadSettings(api: PreferencesApi): Promise<LoadedSettings> {
  const preferences = checkPreferences(await api.read());
  const circles = new Map<string, PreferenceCircle>();
  let cursor: string | undefined;

  for (let page = 0; page < maxCirclePages; page++) {
    const result = await api.circles(cursor);

    for (const circle of result.items) circles.set(circle.id, circle);

    cursor = result.nextCursor;
    if (!cursor) break;
  }

  return { preferences, circles: [...circles.values()] };
}

/** Mute or unmute one circle and leave every other id alone, including ids we cannot name. */
export function setMuted(
  preferences: NotificationPreferences,
  circleId: string,
  muted: boolean,
): NotificationPreferences {
  const others = preferences.mutedGroupIds.filter(id => id !== circleId);

  return { ...preferences, mutedGroupIds: muted ? [...others, circleId] : others };
}

/** Explain muted circles that are not in the list, because saving keeps them muted. */
export function unlistedMutedText({ preferences, circles }: LoadedSettings): string {
  const listed = new Set(circles.map(circle => circle.id));
  const count = preferences.mutedGroupIds.filter(id => !listed.has(id)).length;

  if (!count) return '';

  return count === 1
    ? '1 muted circle is not in this list. It stays muted.'
    : `${count} muted circles are not in this list. They stay muted.`;
}
