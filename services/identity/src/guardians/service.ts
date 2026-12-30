import { randomUUID } from 'node:crypto';
import { IdentityError } from '../registration/errors.js';
import { emailKey } from '../registration/email.js';
import type {
  GuardianAccount,
  GuardianLink,
  GuardianQueries,
  GuardianRepository,
} from './repository.js';
import { isAdult, waitsForParent } from './rules.js';

// A request lasts 7 days; at most 2 open links and 5 requests a day.
const REQUEST_LIFETIME_MS = 7 * 24 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const MAX_OPEN_LINKS = 2;
const MAX_REQUESTS_PER_DAY = 5;

/** A parent link as the API returns it. */
export interface LinkView {
  id: string;
  status: 'PENDING' | 'ACTIVE';
  createdAt: string;
  expiresAt?: string;
}

/** Everything the parent-links screen shows. */
export interface GuardianshipView {
  accountState: 'ACTIVE' | 'WAITING_FOR_PARENT';
  guardians: (LinkView & { email: string; displayName?: string; replacesId?: string })[];
  requests: (LinkView & { child: { displayName: string; email: string } })[];
  children: (LinkView & {
    child: { id: string; displayName: string; email: string };
    replacement?: { id: string; email: string; expiresAt: string };
  })[];
}

/** Hide whether a link exists from anyone who is not part of it. */
function notFound(): IdentityError {
  return new IdentityError(404, 'LINK_NOT_FOUND', 'Parent link was not found');
}

/** Convert a stored link into the API shape. */
function linkView(link: GuardianLink): LinkView {
  return {
    id: link.id,
    status: link.status as LinkView['status'],
    createdAt: link.createdAt.toISOString(),
    // The deadline only matters while an answer is still expected.
    ...(link.status === 'PENDING' ? { expiresAt: link.expiresAt.toISOString() } : {}),
  };
}

/** Say whether this request would take over an approved link instead of adding one. */
function isHandover(link: GuardianLink, open: GuardianLink[]): boolean {
  return (
    link.status === 'PENDING' &&
    open.some(other => other.id === link.replacesId && other.status === 'ACTIVE')
  );
}

/** Rules for asking a parent, answering, handing over, withdrawing and checking the relationship. */
export class GuardianService {
  constructor(
    private readonly repository: GuardianRepository,
    private readonly now: () => number = Date.now,
  ) {}

  /** Show who supervises me, who asked me to be their parent, and whom I supervise. */
  async overview(accountId: string): Promise<GuardianshipView> {
    const now = this.now();
    const { account, links } = await this.repository.openLinksFor(accountId);
    if (!account) throw new IdentityError(401, 'INVALID_SESSION', 'Account is unavailable');

    // An overdue request stays PENDING in the table until the next write, so hide it here.
    const open = links.filter(link => link.status === 'ACTIVE' || link.expiresAt.getTime() > now);

    // A link stops meaning anything once the child is an adult, for both sides.
    const mine = isAdult(account.dateOfBirth, now)
      ? []
      : open.filter(link => link.childId === accountId);

    const others = open.filter(
      link => link.childId !== accountId && !isAdult(link.childBirthDate, now),
    );

    const waiting = waitsForParent(
      {
        dateOfBirth: account.dateOfBirth,
        hasGuardian: mine.some(link => link.status === 'ACTIVE'),
      },
      now,
    );

    return {
      accountState: waiting ? 'WAITING_FOR_PARENT' : 'ACTIVE',
      guardians: mine.map(link => ({
        ...linkView(link),
        email: link.guardianEmail,
        ...(link.guardianName ? { displayName: link.guardianName } : {}),
        ...(isHandover(link, mine) ? { replacesId: link.replacesId! } : {}),
      })),
      requests: others
        // A handover this account started is pending too, but it is not addressed to them.
        .filter(link => link.status === 'PENDING' && link.guardianEmail === account.email)
        .map(link => ({
          ...linkView(link),
          child: { displayName: link.childName, email: link.childEmail },
        })),
      children: others
        .filter(link => link.status === 'ACTIVE')
        .map(link => {
          const handover = others.find(
            other => other.status === 'PENDING' && other.replacesId === link.id,
          );

          return {
            ...linkView(link),
            child: { id: link.childId, displayName: link.childName, email: link.childEmail },
            ...(handover
              ? {
                  replacement: {
                    id: handover.id,
                    email: handover.guardianEmail,
                    expiresAt: handover.expiresAt.toISOString(),
                  },
                }
              : {}),
          };
        }),
    };
  }

  /** Let a teen ask one parent email. Repeating an open request returns the same link. */
  async request(
    childId: string,
    parentEmail: string,
  ): Promise<{ link: LinkView; created: boolean }> {
    const guardianEmail = emailKey(parentEmail);
    const now = new Date(this.now());

    return this.repository.transaction(async queries => {
      const child = await queries.lockChild(childId);
      if (!child) throw new IdentityError(401, 'INVALID_SESSION', 'Account is unavailable');

      if (isAdult(child.dateOfBirth, now.getTime())) {
        throw new IdentityError(403, 'PARENT_NOT_NEEDED', 'Adults do not need a parent link');
      }

      if (child.email.toLowerCase() === guardianEmail.toLowerCase()) {
        throw new IdentityError(400, 'OWN_EMAIL', 'Enter your parent\'s email, not your own');
      }

      await queries.expire(childId, now);
      const open = await queries.openLinks(childId);
      const existing = open.find(link => link.guardianEmail === guardianEmail);
      if (existing) return { link: linkView(existing), created: false };

      // Accepting a handover swaps one link for another, so it takes no extra place.
      if (open.filter(link => !isHandover(link, open)).length >= MAX_OPEN_LINKS) {
        throw new IdentityError(409, 'LINK_LIMIT_REACHED', 'You can have at most two parent links');
      }

      await this.assertDailyLimit(queries, childId, now);

      const link: GuardianLink = {
        id: randomUUID(),
        childId,
        guardianEmail,
        guardianId: null,
        status: 'PENDING',
        createdAt: now,
        expiresAt: new Date(now.getTime() + REQUEST_LIFETIME_MS),
      };

      await queries.insert(link);

      return { link: linkView(link), created: true };
    });
  }

  /** Stop a teen's parent requests, including handovers, after too many in one day. */
  private async assertDailyLimit(
    queries: GuardianQueries,
    childId: string,
    now: Date,
  ): Promise<void> {
    if (
      await queries.requestsSince(childId, new Date(now.getTime() - DAY_MS)) >=
      MAX_REQUESTS_PER_DAY
    ) {
      throw new IdentityError(429, 'TOO_MANY_REQUESTS', 'Try another parent request tomorrow');
    }
  }

  /** Read the link, lock its teen, then read again because it may have changed while waiting. */
  private async lockLink(
    queries: GuardianQueries,
    linkId: string,
  ): Promise<{
    link: GuardianLink;
    child: GuardianAccount;
  }> {
    const found = await queries.link(linkId);
    const child = found && await queries.lockChild(found.childId);
    const link = child && await queries.link(linkId);
    if (!link || !child) throw notFound();

    return { link, child };
  }

  /**
   * Let a current parent ask another adult to take over their link. Only that parent may start it:
   * otherwise a teen could remove a parent by getting any adult to accept.
   */
  async replace(
    guardianId: string,
    linkId: string,
    parentEmail: string,
  ): Promise<{ link: LinkView; created: boolean }> {
    const guardianEmail = emailKey(parentEmail);
    const now = new Date(this.now());

    return this.repository.transaction(async queries => {
      const { link: current, child } = await this.lockLink(queries, linkId);
      if (current.status !== 'ACTIVE' || current.guardianId !== guardianId) throw notFound();

      if (isAdult(child.dateOfBirth, now.getTime())) {
        throw new IdentityError(409, 'LINK_CLOSED', 'This parent link can no longer be changed');
      }

      const guardian = await queries.account(guardianId);
      if (!guardian) throw notFound();

      const ownEmails = [child.email, guardian.email].map(email => email.toLowerCase());
      if (ownEmails.includes(guardianEmail.toLowerCase())) {
        throw new IdentityError(400, 'OWN_EMAIL', 'Enter the new parent\'s email');
      }

      await queries.expire(child.id, now);
      const open = await queries.openLinks(child.id);

      const waiting = open.find(link => link.status === 'PENDING' && link.replacesId === linkId);
      if (waiting?.guardianEmail === guardianEmail) {
        return { link: linkView(waiting), created: false };
      }

      if (waiting || open.some(link => link.guardianEmail === guardianEmail)) {
        throw new IdentityError(409, 'LINK_EXISTS', 'A link or request is already open');
      }

      await this.assertDailyLimit(queries, child.id, now);

      const link: GuardianLink = {
        id: randomUUID(),
        childId: child.id,
        guardianEmail,
        guardianId: null,
        status: 'PENDING',
        createdAt: now,
        expiresAt: new Date(now.getTime() + REQUEST_LIFETIME_MS),
        replacesId: linkId,
      };

      await queries.insert(link);

      return { link: linkView(link), created: true };
    });
  }

  /** Save the parent's yes or no together with its consent record. */
  async answer(
    guardianId: string,
    linkId: string,
    decision: 'accept' | 'decline',
    consentVersion: string | undefined,
    requestId: string,
  ): Promise<void> {
    if (decision === 'accept' && !consentVersion?.trim()) {
      throw new IdentityError(
        400,
        'CONSENT_REQUIRED',
        'Accepting requires the consent version shown',
      );
    }

    const now = new Date(this.now());

    await this.repository.transaction(async queries => {
      const { link, child } = await this.lockLink(queries, linkId);
      const guardian = await queries.account(guardianId);
      // The account email was proved by a sign-in code, so matching it proves who was invited.
      if (!guardian || guardian.email !== link.guardianEmail) throw notFound();

      if (!isAdult(guardian.dateOfBirth, now.getTime())) {
        throw new IdentityError(403, 'ADULT_REQUIRED', 'A parent must be 18 or older');
      }

      const wanted = decision === 'accept' ? 'ACTIVE' : 'DECLINED';
      // A repeated tap or a retried request must not add a second consent record.
      if (link.status === wanted) return;

      if (
        link.status !== 'PENDING' ||
        link.expiresAt <= now ||
        isAdult(child.dateOfBirth, now.getTime())
      ) {
        throw new IdentityError(409, 'LINK_CLOSED', 'This parent request is no longer open');
      }

      await queries.setStatus(link.id, wanted, guardian.id, now);

      await queries.addConsent({
        linkId: link.id,
        guardianId: guardian.id,
        action: decision === 'accept' ? 'GRANTED' : 'DECLINED',
        consentVersion: consentVersion?.trim(),
        requestId,
        at: now,
      });

      if (decision !== 'accept' || !link.replacesId) return;

      const replaced = await queries.link(link.replacesId);
      // A link that already ended needs no change: this is then an ordinary approval.
      if (replaced?.status !== 'ACTIVE' || replaced.childId !== child.id) return;

      // Same transaction as the approval, so the teen is never without a parent and stays signed in.
      await queries.setStatus(replaced.id, 'WITHDRAWN', null, now);

      await queries.addConsent({
        linkId: replaced.id,
        guardianId: replaced.guardianId!,
        action: 'WITHDRAWN',
        requestId,
        at: now,
      });
    });
  }

  /**
   * Let a teen cancel an unanswered request, or a parent cancel their handover
   * or withdraw an approved link.
   */
  async end(accountId: string, linkId: string, requestId: string): Promise<void> {
    const now = new Date(this.now());

    await this.repository.transaction(async queries => {
      const { link, child } = await this.lockLink(queries, linkId);

      if (link.childId === accountId) {
        if (link.status === 'ACTIVE') {
          throw new IdentityError(403, 'PARENT_ONLY', 'Only the parent can end an approved link');
        }

        if (link.status === 'PENDING') await queries.setStatus(link.id, 'CANCELLED', null, now);

        return;
      }

      if (link.replacesId && ['PENDING', 'CANCELLED'].includes(link.status)) {
        const replaced = await queries.link(link.replacesId);

        if (replaced?.status === 'ACTIVE' && replaced.guardianId === accountId) {
          if (link.status === 'PENDING') await queries.setStatus(link.id, 'CANCELLED', null, now);

          return;
        }
      }

      if (link.guardianId !== accountId || !['ACTIVE', 'WITHDRAWN'].includes(link.status)) {
        throw notFound();
      }

      if (link.status === 'WITHDRAWN') return;

      await queries.setStatus(link.id, 'WITHDRAWN', null, now);

      await queries.addConsent({
        linkId: link.id,
        guardianId: accountId,
        action: 'WITHDRAWN',
        requestId,
        at: now,
      });

      const hasGuardian = (await queries.openLinks(child.id)).some(
        open => open.status === 'ACTIVE',
      );

      // Without this, the teen's current full-access login would keep working.
      if (waitsForParent({ dateOfBirth: child.dateOfBirth, hasGuardian }, now.getTime())) {
        await queries.revokeSessions(child.id, now, requestId);
      }
    });
  }

  /** List the teens this adult supervises, for another service's parent screens. */
  async children(guardianId: string): Promise<{ id: string; displayName: string }[]> {
    const { children } = await this.overview(guardianId);

    return children.map(({ child }) => ({ id: child.id, displayName: child.displayName }));
  }

  /** Return only active, under-18 linked parents for the child's payment request screen. */
  async parents(childId: string): Promise<{ id: string; displayName: string }[]> {
    const { account, links } = await this.repository.openLinksFor(childId);
    const now = this.now();
    if (!account || isAdult(account.dateOfBirth, now)) return [];

    return links.flatMap(link =>
      link.childId === childId && link.status === 'ACTIVE' && link.guardianId &&
      !isAdult(link.childBirthDate, now)
        ? [{ id: link.guardianId, displayName: link.guardianName || link.guardianId }]
        : [],
    );
  }

  /** Tell another service whether this adult currently supervises this teen. */
  async isGuardian(guardianId: string, childId: string): Promise<boolean> {
    const birthDate = await this.repository.linkedChildBirthDate(guardianId, childId);

    return birthDate !== undefined && !isAdult(birthDate, this.now());
  }
}
