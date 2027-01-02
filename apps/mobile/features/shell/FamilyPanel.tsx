import React, { type ReactNode } from 'react';
import { View } from 'react-native';
import { Sheet, Pill } from './phoneUi';
import type { DetailPanelProps } from '../../../../packages/member-ui/DetailPanel';

/** The phone counterpart of the family drawer. */
export function FamilyPanel({ title, open, onClose, children }: DetailPanelProps) {
  return open ? <Sheet title={title} onClose={onClose}>
    {children}
    <Pill tone="grey" label="Close" press={onClose} />
  </Sheet> : null;
}

/** One teacher roster entry. */
export function ClassStudentRow({ children }: { children?: ReactNode }) {
  return <View style={{ borderTopWidth: 1, borderColor: '#e2e3ea', paddingVertical: 12, gap: 6 }}>{children}</View>;
}
