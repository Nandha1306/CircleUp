import React, { type ComponentType, type ReactNode } from 'react';

/** A platform may display an existing form in a dialog or a bottom sheet. */
export type DetailPanelProps = { title: string; open: boolean; onClose(): void; children: ReactNode };
export type DetailPanelComponent = ComponentType<DetailPanelProps>;

/** Preserve the inline layout for consumers without a platform panel. */
export function InlineDetailPanel({ open, children }: DetailPanelProps) {
  return open ? <>{children}</> : null;
}
