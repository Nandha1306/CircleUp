export type ArrivalAlertRequest = {
  pinId: string;
  consent: true;
};

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

/** Build the server consent only when the member chose an active saved pin. */
export function arrivalAlertForSelection(
  enabled: boolean,
  pinId?: string,
): ArrivalAlertRequest | undefined {
  if (!enabled) return undefined;
  if (!pinId || !uuid.test(pinId)) {
    throw new Error('Choose an active saved pin before enabling arrival alerts.');
  }

  return { pinId, consent: true };
}

/** Explain the fixed destination and who may receive the in-app notice. */
export function arrivalAlertDisclosure(groupName: string, pinLabel: string) {
  return `Destination: ${pinLabel}. One in-app alert will go to current eligible members of ${groupName}, except you; group mute preferences are respected. This destination is fixed for this share. Changing it requires a new share and fresh consent.`;
}
