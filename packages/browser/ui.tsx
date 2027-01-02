import React, { useEffect, useId, useRef, type ReactNode } from 'react';
import './ui.css';

/** The five states every screen in the design can show. */
export type ScreenState = 'loading' | 'empty' | 'error' | 'removed' | 'off';

const defaults: Record<ScreenState, { title: string; text: string; action?: string }> = {
  loading: { title: 'Loading', text: 'This takes a moment.' },
  empty: { title: 'Nothing here yet', text: '' },
  error: { title: 'We couldn’t load this', text: 'Check your connection. Nothing you did is lost.', action: 'Try again' },
  removed: { title: 'You are no longer a member', text: 'You left this circle or the owner removed you.', action: 'Your circles' },
  off: { title: 'This feature is turned off', text: 'It is off for this circle.', action: 'Go back' },
};

/** One full-area state: a drawing, a title, a line of text and at most one button. */
export function StateView({ state, title, text, action, onAction }: {
  state: ScreenState;
  title?: string;
  text?: string;
  action?: string;
  onAction?: () => void;
}) {
  const fallback = defaults[state];
  const button = action ?? fallback.action;

  return <div className={`cu-state cu-state-${state}`} role={state === 'error' ? 'alert' : 'status'}>
    <span className="cu-state-art" aria-hidden="true">{state === 'empty' ? '+' : ''}</span>
    <strong>{title ?? fallback.title}</strong>
    <p>{text ?? fallback.text}</p>
    {onAction && button && <button type="button" onClick={onAction}>{button}</button>}
  </div>;
}

/** A modal question. The native dialog element gives focus trapping and Escape to close. */
export function Dialog({ title, onClose, children, open = true }: {
  title: string;
  onClose(): void;
  children: ReactNode;
  /** Keep draft controls mounted while a drawer is closed. */
  open?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();

  useEffect(() => {
    if (!open) return;
    const dialog = ref.current;
    const previous = typeof document === 'undefined' ? null : document.activeElement;
    // Test environments have no showModal, so fall back to the plain open attribute.
    if (dialog?.showModal) dialog.showModal();
    else dialog?.setAttribute('open', '');

    return () => {
      if (dialog?.open && typeof dialog.close === 'function') dialog.close();
      // React may remove the dialog before its passive cleanup runs. Keep the
      // original trigger explicitly so unmounting also restores keyboard focus.
      if (typeof HTMLElement !== 'undefined' && previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [open]);

  return <dialog ref={ref} hidden={!open} className="cu-dialog" aria-labelledby={heading} onCancel={event => { event.preventDefault(); onClose(); }}>
    <h2 id={heading}>{title}</h2>
    {children}
  </dialog>;
}

const avatarColours = ['#d8c8f8', '#ffb4a0', '#a9e3c6', '#a9ccf8', '#f4c0d8'];

/** A person's initial on a colour that stays the same for that person. */
export function Avatar({ name, id = name, size = 40 }: { name: string; id?: string; size?: number }) {
  const colour = avatarColours[[...id].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % avatarColours.length];

  return <span className="cu-avatar" aria-hidden="true" style={{ width: size, height: size, background: colour, fontSize: size * 0.4 }}>
    {name.slice(0, 1).toUpperCase()}
  </span>;
}
