import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Job, Letter } from './delivery.js';

type InviteEmail = { recipient: string; groupName: string; expiresAt: string };

/** Asks Groups for the address of one invitation, with the Notifications certificate. */
export class InviteEmails {
  private readonly client: grpc.Client;
  private readonly method: grpc.MethodDefinition<{ inviteId: string }, InviteEmail>;

  constructor(address: string, tlsDir: string) {
    const service = loadSync('docs v2/internal.proto')[
      'circleup.internal.v1.MembershipService'
    ] as grpc.ServiceDefinition;
    const read = (name: string) => readFileSync(join(tlsDir, name + '.pem'));

    this.method = service.GetInviteEmail as typeof this.method;
    this.client = new grpc.Client(
      address,
      grpc.credentials.createSsl(read('ca'), read('key'), read('cert')),
    );
  }

  /** The current address and circle name, or undefined when the invitation is no longer open. */
  find(inviteId: string): Promise<InviteEmail | undefined> {
    return new Promise((resolve, reject) => {
      this.client.makeUnaryRequest(
        this.method.path,
        this.method.requestSerialize,
        this.method.responseDeserialize,
        { inviteId },
        { deadline: Date.now() + 1200 },
        (error, invite) => {
          if (error?.code === grpc.status.NOT_FOUND) return resolve(undefined);
          // A fixed message, so a provider error can never carry the address into a log.
          if (error || !invite) return reject(Error('Invitation lookup unavailable'));
          resolve(invite);
        },
      );
    });
  }

  /** Wait until Groups can be reached. */
  ready(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.client.waitForReady(Date.now() + 2000, error =>
        error ? reject(Error('Invitation lookup unavailable')) : resolve());
    });
  }

  close(): void {
    this.client.close();
  }
}

/** The public web address shown in emails, checked once at startup. */
export function webAddress(value = ''): string {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1'].includes(url.hostname);

  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw Error('MEMBER_WEB_ORIGIN must be an https address');
  }

  return url.origin;
}

/** Owners choose circle names, so one that looks like a web link never reaches a stranger's mail. */
function safeName(name: string): string {
  const text = name.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();

  return !text || /:\/\/|\S\.\p{L}{2,}/u.test(text) ? 'a circle' : `"${text}"`;
}

/** Build the text just before sending. It holds no private link: signing in shows the invitation. */
export function inviteLetters(find: InviteEmails['find'], web: string) {
  return async (job: Job): Promise<Letter | undefined> => {
    // Identity sends its own sign-in codes; this worker knows only invitations.
    if (job.kind !== 'invite.created') return undefined;

    const invite = await find(job.reference_id);
    if (!invite) return undefined;

    return {
      recipient: invite.recipient,
      subject: 'You have a CircleUp invitation',
      text:
        `Someone invited you to ${safeName(invite.groupName)} on CircleUp.\n\n` +
        `Open ${web} and sign in with this email address. ` +
        'Your invitation is under My circles, in "Invitations for you".\n\n' +
        'It lasts 24 hours. If you do not know who sent it, ignore this email.',
      expiresAt: Date.parse(invite.expiresAt),
    };
  };
}
