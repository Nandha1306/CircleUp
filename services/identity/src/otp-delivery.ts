// Internal delivery contract: only a trusted adapter receives plaintext OTP digits.
/** The message handed to a delivery adapter. */
export interface OtpEmail {
  readonly deliveryId: string;
  readonly recipient: string;
  readonly code: string;
  readonly expiresAt: number;
}

/** Anything that can deliver a code. */
export interface OtpDelivery {
  /** Accept one sensitive OTP message; resolve when the adapter finishes, or reject on failure. */
  send(message: OtpEmail): Promise<void>;
}

/** Captures messages for local tests; deliberately provides no network or HTTP inbox. */
export class FakeOtpMailbox implements OtpDelivery {
  private readonly messages: OtpEmail[] = [];

  /** Prevent the plaintext fake inbox from being created or used outside explicit local/test mode. */
  private assertLocal(): void {
    if (
      process.env.NODE_ENV === 'production' ||
      (process.env.NODE_ENV !== 'test' && process.env.CIRCLEUP_LOCAL !== '1')
    ) {
      throw new Error('Fake OTP mailbox requires test or non-production local mode');
    }
  }

  /** Refuse unsafe configuration as soon as a caller creates this mailbox. */
  constructor() {
    this.assertLocal();
  }

  /** Capture a copy in memory for trusted local inspection; this does not send a real email. */
  async send(message: OtpEmail): Promise<void> {
    this.assertLocal();
    // Copy the message so the caller cannot later change captured evidence.
    this.messages.push({ ...message });
  }

  /** Return copies of this recipient's messages without exposing mutable inbox records. */
  read(recipient: string): OtpEmail[] {
    this.assertLocal();

    // Return recipient-scoped copies; changing a test result cannot modify the stored inbox.
    return this.messages
      .filter((message) => message.recipient === recipient.trim())
      .map((message) => ({ ...message }));
  }

  /** Drop captured messages after a test/demo; this does not revoke codes in the OTP lifecycle. */
  clear(): void {
    this.assertLocal();
    this.messages.length = 0;
  }
}
