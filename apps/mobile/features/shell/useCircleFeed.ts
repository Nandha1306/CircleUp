import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { createNativeClient } from '../../../../packages/realtime-client/native';
import type { NamedMember } from '../../../../packages/member-ui/names';
import type { MemberSessionAccess } from '../../../../packages/member-ui/session';
import type { Group } from '../auth/api';
import type { LoginController } from '../auth/controller';
import { controllerMemberSession } from './member-session';

export type CircleTab = { controller: LoginController; origin: string; group: Group };

// A standalone native tab has no Groups panel to own its revocation subscription.
/** Session, members and live updates of one circle tab; also notices when access to the circle is lost. */
export function useCircleFeed({ controller, origin, group }: CircleTab) {
  const [session, setSession] = useState<MemberSessionAccess>();
  const [members, setMembers] = useState<NamedMember[]>([]);
  const [denied, setDenied] = useState(false);
  const [version, setVersion] = useState(0);
  const [chats, setChats] = useState(0);

  useEffect(() => {
    let mounted = true;
    let feed: ReturnType<typeof createNativeClient> | undefined;

    // Losing access to the circle replaces the screen with a message.
    const revoke = () => {
      if (mounted) setDenied(true);
    };

    // A new version number makes the open screen re-read.
    const refresh = () => {
      if (mounted) setVersion(value => value + 1);
    };

    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') refresh();
    });

    void controllerMemberSession(controller)
      .then(member => {
        if (!mounted || !member.identity) return;

        feed = createNativeClient({
          actorKey: member.identity.userId + '/' + member.identity.sessionId,
          apiOrigin: origin,
          socketUrl: origin.replace(/^https:/, 'wss:') + '/v1/realtime/socket',
          token: signal => member.access(signal),
          snapshot: async (groupId, signal) => {
            const response = await fetch(`${origin}/v1/groups/${groupId}/members`, {
              signal,
              credentials: 'omit',
              headers: { Authorization: 'Bearer ' + await member.access(signal) },
            });

            // Groups answers 404 to someone who is no longer a member; the feed must stop, not retry.
            if (!response.ok) {
              throw Object.assign(new Error('Members unavailable'), {
                status: response.status === 404 ? 403 : response.status,
              });
            }

            return (await response.json() as { items: NamedMember[] }).items;
          },
          apply: (_groupId, items) => {
            if (!mounted) return;
            setMembers(items as NamedMember[]);
            refresh();
          },
          chat: () => {
            if (mounted) setChats(value => value + 1);
          },
          clear: revoke,
        });

        feed.subscribe(group.id);
        feed.connect();
        setSession(member);
      })
      .catch(revoke);

    return () => {
      mounted = false;
      listener.remove();
      feed?.close();
    };
  }, [controller, group.id, origin]);

  return { session, members, denied, version, chats };
}
