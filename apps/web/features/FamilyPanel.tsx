import React, { type ReactNode } from 'react';
import { Dialog } from '../../../packages/browser/ui';
import type { DetailPanelProps } from '../../../packages/member-ui/DetailPanel';
import './family-panel.css';

/** A keyboard-accessible dialog for family settings and handover. */
export function FamilyPanel({ title, open, onClose, children }: DetailPanelProps) {
  return <Dialog title={title} open={open} onClose={onClose}>
    <div className={title === 'New class' ? 'family-panel class-create' : 'family-panel'}>
      {children}
      <button type="button" onClick={onClose}>Close</button>
    </div>
  </Dialog>;
}

/** One teacher roster entry. */
export function ClassStudentRow({ children }: { children?: ReactNode }) {
  return <div className="class-student-row">{children}</div>;
}
