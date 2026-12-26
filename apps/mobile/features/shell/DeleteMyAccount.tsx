import React, { useMemo } from 'react';
import {
  createDeletionApi,
  DeleteAccount,
  fetchOwnedCircles,
} from '../../../../packages/member-ui/deletion';
import type { MemberSessionAccess } from '../../../../packages/member-ui/session';
import { memberControls } from '../../MemberControls';

/** Native Delete my account control for one signed-in member. */
export function DeleteMyAccount({
  identityOrigin,
  groupsOrigin,
  session,
  signedOut,
  current,
  sessionKey,
}: {
  identityOrigin: string;
  groupsOrigin: string;
  session: MemberSessionAccess;
  signedOut(notice: string): void;
  current?(): boolean;
  sessionKey?: string | number;
}) {
  const api = useMemo(
    () =>
      createDeletionApi({
        origin: identityOrigin,
        platform: 'mobile',
        email: session.identity?.email ?? '',
        access: signal => session.access(signal),
        current,
      }),
    [identityOrigin, session, sessionKey],
  );

  return (
    <DeleteAccount
      {...memberControls}
      api={api}
      ownedCircles={() =>
        fetchOwnedCircles(groupsOrigin, session.identity?.userId ?? '', () => session.access())
      }
      signedOut={signedOut}
      current={current}
      sessionKey={sessionKey}
    />
  );
}
