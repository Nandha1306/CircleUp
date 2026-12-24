import { useEffect, useState } from 'react';
import { isRinging, type Call } from './model';

/** Tell whether this member is being rung, and update when the ring time ends. */
export function useRinging(call: Call | undefined, selfId: string): boolean {
  const [, update] = useState(0);
  const ringing = call !== undefined && isRinging(call, selfId);
  const until = call?.ringsUntil;

  useEffect(() => {
    if (!ringing || !until) return;

    const timer = setTimeout(() => update(count => count + 1), Date.parse(until) - Date.now() + 50);
    return () => clearTimeout(timer);
  }, [ringing, until]);

  return ringing;
}
