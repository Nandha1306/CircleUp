import { useEffect, useState } from 'react';

/** Matches the wait Identity enforces between two codes. */
const RESEND_WAIT_MS = 60_000;

/** A display-only countdown before another code can be asked for; Identity still enforces it. */
export function useResend() {
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(Date.now);
  const seconds = Math.max(0, Math.ceil((until - now) / 1000));
  const waiting = seconds > 0;

  useEffect(() => {
    if (!waiting) return;

    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [waiting]);

  return {
    seconds,
    start() {
      setNow(Date.now());
      setUntil(Date.now() + RESEND_WAIT_MS);
    },
  };
}
