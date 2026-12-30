/** A member's notification choices, in the shape the API reads and saves. */
export type NotificationPreferences = {
  email: boolean;
  push: boolean;
  mutedGroupIds: string[];
};

/** Preference response metadata is read-only and is never part of a PUT body. */
export type PreferenceResponse = NotificationPreferences & { lockedByParent?: boolean };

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
  /** Present and true only while Identity confirms at least one parent lock. */
  lockedByParent: boolean;
};

/** Shared words, so both screens describe the same behavior. */
export const settingsText = {
  email: 'Email is used for circle invitations when email delivery is available. ' +
    'Sign-in codes are always sent.',
  push: 'Notices reach only the browsers and Android phones where you turned them on.',
  mute: 'Muted circles send no invitation emails or browser or phone notices. ' +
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
  const response = await api.read();
  const preferences = checkPreferences(response);
  const lockedByParent = Boolean(
    response && typeof response === 'object' &&
    (response as { lockedByParent?: unknown }).lockedByParent === true,
  );
  const circles = new Map<string, PreferenceCircle>();
  let cursor: string | undefined;

  for (let page = 0; page < maxCirclePages; page++) {
    const result = await api.circles(cursor);

    for (const circle of result.items) circles.set(circle.id, circle);

    cursor = result.nextCursor;
    if (!cursor) break;
  }

  return { preferences, circles: [...circles.values()], lockedByParent };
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

/** Circles that are muted in one set of choices but not in the other. */
function changedCircles(stored: NotificationPreferences, draft: NotificationPreferences): string[] {
  return [
    ...stored.mutedGroupIds.filter(id => !draft.mutedGroupIds.includes(id)),
    ...draft.mutedGroupIds.filter(id => !stored.mutedGroupIds.includes(id)),
  ];
}

/** Whether the member changed something that is not saved yet. */
export function hasChanges(stored: NotificationPreferences, draft: NotificationPreferences): boolean {
  return (
    draft.email !== stored.email ||
    draft.push !== stored.push ||
    changedCircles(stored, draft).length > 0
  );
}

/**
 * Put the member's unsaved changes on top of freshly read choices.
 * What the member did not touch follows the server, so a change made on another device survives.
 */
export function keepChanges(
  stored: NotificationPreferences,
  draft: NotificationPreferences,
  fresh: NotificationPreferences,
): NotificationPreferences {
  let result: NotificationPreferences = {
    email: draft.email === stored.email ? fresh.email : draft.email,
    push: draft.push === stored.push ? fresh.push : draft.push,
    mutedGroupIds: fresh.mutedGroupIds,
  };

  for (const id of changedCircles(stored, draft)) {
    result = setMuted(result, id, draft.mutedGroupIds.includes(id));
  }

  return result;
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
