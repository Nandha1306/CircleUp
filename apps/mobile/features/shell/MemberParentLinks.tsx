import React, { useMemo } from 'react';
import { createGuardianApi, ParentLinking } from '../../../../packages/member-ui/guardians';
import type { MemberSession } from '../../../../packages/member-ui/session';
import { memberControls } from '../../MemberControls';
import { FamilyPanel } from './FamilyPanel';

/** The standalone native entry shares its existing Identity login and transport. */
export function MemberParentLinks({ session, origin }: { session: MemberSession; origin: string }) {
  const epoch = session.sessionEpoch;

  const api = useMemo(
    () =>
      createGuardianApi({
        origin,
        platform: 'mobile',
        access: signal => session.guardianAccess(signal),
        refresh: async signal => {
          await session.refresh(signal);
        },
        current: () => session.sessionEpoch === epoch && Boolean(session.identity),
        unauthorized: () => session.dispose(),
      }),
    [session, origin, epoch],
  );

  return <ParentLinking key={epoch} {...memberControls} api={api} waiting={false} Panel={FamilyPanel} />;
}
