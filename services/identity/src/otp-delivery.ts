// Internal delivery contract: only a trusted adapter receives plaintext OTP digits.
export interface OtpEmail {
  readonly recipient: string;
  readonly code: string;
  readonly expiresAt: number;
}

export interface OtpDelivery {
  send(message: OtpEmail): Promise<void>;
}

/** Captures messages for local tests; deliberately provides no network or HTTP inbox. */
export class FakeOtpMailbox implements OtpDelivery {
  private readonly messages: OtpEmail[] = [];

  private assertLocal(): void {
    if (process.env.NODE_ENV === 'production' ||
        (process.env.NODE_ENV !== 'test' && process.env.CIRCLEUP_LOCAL !== '1')) {
      throw new Error('Fake OTP mailbox requires test or non-production local mode');
    }
  }

  constructor() {
    this.assertLocal();
  }

  async send(message: OtpEmail): Promise<void> {
    this.assertLocal();
    // Copy the message so the caller cannot later change captured evidence.
    this.messages.push({ ...message });
  }

  read(recipient: string): OtpEmail[] {
    this.assertLocal();
    // Return recipient-scoped copies; changing a test result cannot modify the stored inbox.
    return this.messages.filter((message) => message.recipient === recipient.trim())
      .map((message) => ({ ...message }));
  }

  clear(): void {
    this.assertLocal();
    this.messages.length = 0;
  }
}
