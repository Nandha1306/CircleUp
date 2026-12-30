import type { MemberSessionAccess } from '../member-ui/session';

/** Shared authenticated report transport; retries keep the caller's request key. */
export function sendMemberReport(
  origin: string,
  session: MemberSessionAccess,
  target: { targetType: 'group' | 'user' | 'message'; targetId: string; reason: string },
  key: string,
) {
  return session.access().then(token => fetch(origin + '/v1/reports', {
    method: 'POST', credentials: 'omit',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(target),
  }));
}
