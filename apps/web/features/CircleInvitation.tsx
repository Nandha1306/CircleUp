import type { InvitationCardProps } from '../../../packages/groups-ui/MyInvites';

/** The invitation API supplies a circle name; it does not expose its private roster. */
export function CircleInvitation({ invite, busy, accept, decline }: InvitationCardProps) {
  return <article className="circle-invitation" aria-label={'Invitation to ' + invite.groupName}>
    <header><small>You’re invited</small><h3>{invite.groupName}</h3></header>
    <div>
      <p>Join your people in one circle. The circle’s joining rules apply.</p>
      <p>Members see your name. Your location is shared only when you turn it on.</p>
      <div className="circle-invitation-actions">
        <button type="button" className="invitation-decline" disabled={busy}
          aria-label={'Decline invitation to ' + invite.groupName} onClick={decline}>Decline</button>
        <button type="button" disabled={busy}
          aria-label={'Accept invitation to ' + invite.groupName} onClick={accept}>Join circle</button>
      </div>
    </div>
  </article>;
}
